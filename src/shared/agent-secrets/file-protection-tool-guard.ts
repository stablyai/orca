/**
 * PreToolUse inspector for Hybrid Agent File Protection (`soft-scrub` & `hard` rules).
 * Blocks direct AI read, write, edit, copy, rename/move, symlink, archive, and delete operations
 * targeting protected files, while letting normal app/test/service commands run unobstructed.
 */
import { evaluateFileProtectionPath, type FileProtectionRule } from './file-protection-rules'
import { hasRecursiveFlag, inspectDirectoryOperandSync } from './file-protection-descendant-scan'
import { extractRecursiveDirOperands } from './recursive-command-operands'
import {
  extractCommandString,
  extractCwdFromInput,
  NESTED_SHELLS,
  SHELL_COMPOUND_KEYWORDS,
  SHELL_WRAPPERS,
  splitShellSegments,
  tokenizeShellSegment,
  WRAPPER_VALUE_OPTIONS
} from './shell-command-parser'

const FILE_TOOL_NAMES = new Set(
  'read read_file view_file edit edit_file multiedit write write_file create_file delete_file remove_file move_file rename_file copy_file patch_file apply_patch notebookedit grep grep_search glob find_by_name replace_file_content multi_replace_file_content'.split(
    ' '
  )
)
const SEARCH_FILE_TOOLS = new Set(['grep', 'grep_search', 'glob', 'find_by_name'])
const DIR_MUTATION_FILE_TOOLS = new Set(
  'delete_file remove_file move_file rename_file copy_file'.split(' ')
)
const SHELL_TOOL_NAMES = new Set('bash shell run_command execute_command terminal exec'.split(' '))

const FILE_INPUT_KEYS =
  'file_path filePath path Path AbsolutePath absolutePath DirectoryPath SearchPath target_file TargetFile filename notebook_path source src from destination dest to old_path new_path target'.split(
    ' '
  )

const SHELL_PROTECTED_COMMANDS = new Set(
  'cat head tail less more bat nl tac rev grep egrep fgrep rg ag ack sed awk gawk cut sort uniq wc strings xxd od hexdump base64 source . cp mv ln install rsync tar zip unzip gzip bzip2 xz dd scp sftp curl wget rm unlink shred truncate chmod chown touch tee git code vi vim nano python python3 node perl ruby php find'.split(
    ' '
  )
)

const MAX_SHELL_SEGMENTS = 32

function extractCandidatePathsFromToolInput(input: unknown): string[] {
  if (typeof input !== 'object' || input === null) {
    return []
  }
  const rec = input as Record<string, unknown>
  const out: string[] = []
  for (const key of FILE_INPUT_KEYS) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim()) {
      out.push(val.trim())
    }
  }
  if (Array.isArray(rec.paths)) {
    for (const item of rec.paths) {
      if (typeof item === 'string' && item.trim()) {
        out.push(item.trim())
      }
    }
  }
  return out
}

function scanCommandTextFallback(
  commandStr: string,
  activeRules: readonly FileProtectionRule[]
): ToolFileProtectionDecision | null {
  const tokens = commandStr.match(/[A-Za-z0-9_./~-]+/g) ?? []
  for (const token of tokens) {
    const match = evaluateFileProtectionPath(token, activeRules)
    if (match && match.mode !== 'allow') {
      return {
        allowed: false,
        mode: match.mode,
        rule: match.rule,
        target: token,
        reason: `Blocked by Orca File Protection (${match.mode}, rule "${match.rule.pattern}"): unparseable shell command references protected path "${token}".`
      }
    }
  }
  return null
}

export type ToolFileProtectionDecision =
  | { allowed: true }
  | {
      allowed: false
      mode: 'soft-scrub' | 'hard'
      rule: FileProtectionRule
      target: string
      reason: string
    }

export function evaluateAgentToolFileAccess(
  toolName: string,
  input: unknown,
  rules: readonly FileProtectionRule[],
  cwd?: string
): ToolFileProtectionDecision {
  const normalizedTool = toolName.trim().toLowerCase()
  const activeRules = rules.filter((r) => r.enabled)
  const protectiveRule = activeRules.find((r) => r.mode !== 'allow')
  if (!protectiveRule) {
    return { allowed: true }
  }

  const effectiveCwd = extractCwdFromInput(input) ?? cwd

  if (FILE_TOOL_NAMES.has(normalizedTool)) {
    const candidates = extractCandidatePathsFromToolInput(input)
    for (const candidate of candidates) {
      const match = evaluateFileProtectionPath(candidate, activeRules)
      if (match && match.mode !== 'allow') {
        return {
          allowed: false,
          mode: match.mode,
          rule: match.rule,
          target: candidate,
          reason: `Blocked by Orca File Protection (${match.mode}, rule "${match.rule.pattern}"): direct access to "${candidate}" is not allowed.`
        }
      }
    }
    if (SEARCH_FILE_TOOLS.has(normalizedTool) || DIR_MUTATION_FILE_TOOLS.has(normalizedTool)) {
      const targets =
        candidates.length > 0 ? candidates : SEARCH_FILE_TOOLS.has(normalizedTool) ? ['.'] : []
      for (const target of targets) {
        const block = inspectDirectoryOperandSync({
          rawTarget: target,
          cwd: effectiveCwd,
          activeRules,
          fallbackRule: protectiveRule,
          verb: `tool "${normalizedTool}" on`,
          allowMissing: true
        })
        if (block) {
          return { allowed: false, ...block }
        }
      }
    }
    return { allowed: true }
  }

  if (SHELL_TOOL_NAMES.has(normalizedTool)) {
    const commandStr = extractCommandString(input)
    if (!commandStr) {
      return { allowed: true }
    }
    const parsed = splitShellSegments(commandStr)
    const fallbackDeny = parsed.unreliable ? scanCommandTextFallback(commandStr, activeRules) : null
    if (fallbackDeny) {
      return fallbackDeny
    }
    const segments = [...parsed.segments]
    for (let segIdx = 0; segIdx < segments.length && segIdx < MAX_SHELL_SEGMENTS; segIdx += 1) {
      const rawSegment = segments[segIdx]!
      const tokens = tokenizeShellSegment(rawSegment.trim())
      if (tokens.length === 0) {
        continue
      }
      let cmdIdx = 0
      while (cmdIdx < tokens.length) {
        const tok = tokens[cmdIdx]!
        if (
          /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok) ||
          SHELL_COMPOUND_KEYWORDS.has(tok.toLowerCase())
        ) {
          cmdIdx += 1
          continue
        }
        const wrapper = (tok.split('/').pop() ?? tok).toLowerCase()
        if (SHELL_WRAPPERS.has(wrapper)) {
          const valueOpts = WRAPPER_VALUE_OPTIONS[wrapper]
          cmdIdx += 1
          while (cmdIdx < tokens.length && tokens[cmdIdx]!.startsWith('-')) {
            const flag = tokens[cmdIdx]!
            cmdIdx += 1
            if (flag === '--') {
              break
            }
            if (wrapper === 'env') {
              if ((flag === '-S' || flag === '--split-string') && cmdIdx < tokens.length) {
                segments.push(...splitShellSegments(tokens[cmdIdx]!).segments)
                cmdIdx += 1
                continue
              }
              if (flag.startsWith('-S=') || flag.startsWith('--split-string=')) {
                segments.push(...splitShellSegments(flag.slice(flag.indexOf('=') + 1)).segments)
                continue
              }
            }
            if (!flag.includes('=') && valueOpts?.has(flag) && cmdIdx < tokens.length) {
              cmdIdx += 1
            }
          }
          continue
        }
        break
      }
      const cmdToken = tokens[cmdIdx]
      if (!cmdToken) {
        continue
      }
      const cmdBase = (cmdToken.split('/').pop() ?? cmdToken).toLowerCase()
      let nestedBodyIdx = -1
      if (NESTED_SHELLS.has(cmdBase)) {
        const cFlagIdx = tokens.findIndex((t, i) => i > cmdIdx && /^-[a-zA-Z]*c$/.test(t))
        if (cFlagIdx !== -1 && tokens[cFlagIdx + 1]) {
          const nested = splitShellSegments(tokens[cFlagIdx + 1]!)
          segments.push(...nested.segments)
          const nestedFallback = nested.unreliable
            ? scanCommandTextFallback(tokens[cFlagIdx + 1]!, activeRules)
            : null
          if (nestedFallback) {
            return nestedFallback
          }
          nestedBodyIdx = cFlagIdx + 1
        }
      }
      const hasRedirect = rawSegment.includes('<') || rawSegment.includes('>')
      if (nestedBodyIdx !== -1 && !hasRedirect) {
        continue
      }
      if (!SHELL_PROTECTED_COMMANDS.has(cmdBase) && !hasRedirect) {
        continue
      }
      const isRecursive = hasRecursiveFlag(cmdBase, tokens, cmdIdx)
      for (let i = cmdIdx + 1; i < tokens.length; i += 1) {
        if (i === nestedBodyIdx) {
          continue
        }
        const rawArg = tokens[i]!
        if (rawArg.startsWith('-') && !rawArg.includes('=')) {
          continue
        }
        const cleaned = rawArg
          .replace(/^[0-9]*>>?/, '')
          .replace(/^</, '')
          .replace(/^--?[A-Za-z0-9_-]+=/, '')
        if (!cleaned) {
          continue
        }
        const candidates = [cleaned]
        const matches = cleaned.match(/[A-Za-z0-9_./~-]+/g)
        if (matches && matches.length > 1) {
          candidates.push(...matches)
        }
        for (const candidate of candidates) {
          const match = evaluateFileProtectionPath(candidate, activeRules)
          if (match && match.mode !== 'allow') {
            return {
              allowed: false,
              mode: match.mode,
              rule: match.rule,
              target: candidate,
              reason: `Blocked by Orca File Protection (${match.mode}, rule "${match.rule.pattern}"): command "${cmdBase}" cannot access, copy, rename, or delete "${candidate}".`
            }
          }
        }
      }
      if (isRecursive) {
        for (const operand of extractRecursiveDirOperands(cmdBase, tokens, cmdIdx, effectiveCwd)) {
          if (operand.denyReason) {
            return {
              allowed: false,
              mode: protectiveRule.mode === 'hard' ? 'hard' : 'soft-scrub',
              rule: protectiveRule,
              target: operand.target,
              reason: operand.denyReason
            }
          }
          const block = inspectDirectoryOperandSync({
            rawTarget: operand.target,
            cwd: effectiveCwd,
            activeRules,
            fallbackRule: protectiveRule,
            verb: `recursive "${cmdBase}" on`,
            allowMissing: operand.allowMissing
          })
          if (block) {
            return { allowed: false, ...block }
          }
        }
      }
    }
    if (segments.length > MAX_SHELL_SEGMENTS) {
      return {
        allowed: false,
        mode: protectiveRule.mode === 'hard' ? 'hard' : 'soft-scrub',
        rule: protectiveRule,
        target: commandStr.slice(0, 80),
        reason: `Blocked by Orca File Protection: command exceeds the ${MAX_SHELL_SEGMENTS}-segment inspection limit.`
      }
    }
  }

  return { allowed: true }
}
