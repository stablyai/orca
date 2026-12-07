/**
 * PreToolUse inspector for Hybrid Agent File Protection (`soft-scrub` & `hard` rules).
 * Blocks direct AI read, write, edit, copy, rename/move, symlink, archive, and delete operations
 * targeting protected files, while letting normal app/test/service commands (`npm run start:dev`,
 * `pnpm test:e2e`, etc.) run unobstructed so `.env`-based apps keep working.
 */
import { evaluateFileProtectionPath, type FileProtectionRule } from './file-protection-rules'

const FILE_TOOL_NAMES = new Set([
  'read',
  'read_file',
  'view_file',
  'edit',
  'edit_file',
  'multiedit',
  'write',
  'write_file',
  'create_file',
  'delete_file',
  'remove_file',
  'move_file',
  'rename_file',
  'copy_file',
  'patch_file',
  'apply_patch',
  'notebookedit',
  'grep',
  'grep_search',
  'glob',
  'find_by_name',
  'replace_file_content',
  'multi_replace_file_content'
])

const SHELL_TOOL_NAMES = new Set([
  'bash',
  'shell',
  'run_command',
  'execute_command',
  'terminal',
  'exec'
])

const FILE_INPUT_KEYS = [
  'file_path',
  'filePath',
  'path',
  'Path',
  'target_file',
  'TargetFile',
  'filename',
  'notebook_path',
  'source',
  'src',
  'from',
  'destination',
  'dest',
  'to',
  'old_path',
  'new_path',
  'target'
] as const

const SHELL_PROTECTED_COMMANDS = new Set([
  // Read / inspect / dump
  'cat',
  'head',
  'tail',
  'less',
  'more',
  'bat',
  'nl',
  'tac',
  'rev',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ag',
  'ack',
  'sed',
  'awk',
  'gawk',
  'cut',
  'sort',
  'uniq',
  'wc',
  'strings',
  'xxd',
  'od',
  'hexdump',
  'base64',
  'source',
  '.',
  // Copy / move / rename / symlink / archive / transfer
  'cp',
  'mv',
  'ln',
  'install',
  'rsync',
  'tar',
  'zip',
  'unzip',
  'gzip',
  'bzip2',
  'xz',
  'dd',
  'scp',
  'sftp',
  'curl',
  'wget',
  // Delete / mutate / edit
  'rm',
  'unlink',
  'shred',
  'truncate',
  'chmod',
  'chown',
  'touch',
  'tee',
  'git',
  'code',
  'vi',
  'vim',
  'nano',
  // Inline interpreters
  'python',
  'python3',
  'node',
  'perl',
  'ruby',
  'php'
])

function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        i += 1
        current += segment[i]!
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      continue
    }
    if (ch === '\\' && i + 1 < segment.length) {
      i += 1
      current += segment[i]!
      continue
    }
    current += ch
  }
  if (current) {
    tokens.push(current)
  }
  return tokens
}

function extractCommandString(input: unknown): string | null {
  if (typeof input === 'string') {
    return input
  }
  if (typeof input !== 'object' || input === null) {
    return null
  }
  const rec = input as Record<string, unknown>
  for (const key of ['command', 'CommandLine', 'cmd', 'script']) {
    if (typeof rec[key] === 'string' && rec[key].trim()) {
      return rec[key]
    }
  }
  return null
}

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
  rules: readonly FileProtectionRule[]
): ToolFileProtectionDecision {
  const normalizedTool = toolName.trim().toLowerCase()
  const activeRules = rules.filter((r) => r.enabled)
  if (activeRules.length === 0) {
    return { allowed: true }
  }

  if (FILE_TOOL_NAMES.has(normalizedTool)) {
    for (const candidate of extractCandidatePathsFromToolInput(input)) {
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
    return { allowed: true }
  }

  if (SHELL_TOOL_NAMES.has(normalizedTool)) {
    const commandStr = extractCommandString(input)
    if (!commandStr) {
      return { allowed: true }
    }
    for (const rawSegment of commandStr.split(/&&|\|\||;|\||\n/)) {
      const tokens = tokenizeShellSegment(rawSegment.trim())
      if (tokens.length === 0) {
        continue
      }
      let cmdIdx = 0
      while (cmdIdx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cmdIdx]!)) {
        cmdIdx += 1
      }
      const cmdToken = tokens[cmdIdx]
      if (!cmdToken) {
        continue
      }
      const cmdBase = (cmdToken.split('/').pop() ?? cmdToken).toLowerCase()
      const hasRedirect = rawSegment.includes('<') || rawSegment.includes('>')
      if (!SHELL_PROTECTED_COMMANDS.has(cmdBase) && !hasRedirect) {
        continue
      }
      for (let i = cmdIdx + 1; i < tokens.length; i += 1) {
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
    }
  }

  return { allowed: true }
}
