// Resolves the effective working directory of a completed tool call (including explicit cwd/workdir
// fields and directory changes preceding a shell-invoked apply_patch envelope).
import {
  APPLY_COMMAND,
  commandName,
  isAbsoluteForContext,
  isApplyInvocation,
  isWinPathContext,
  parseEnvCommand,
  parseInputRecord,
  resolveCdTarget,
  resolveForContext,
  shellCommandWordLists,
  splitShellCommands,
  stripShellControlPrefix
} from './bot-turn-shell-lex'

export { isAbsoluteForContext, isWinPathContext }

const COMMAND_PATCH_TOOLS = new Set([
  'exec',
  'shell',
  'local_shell',
  'exec_command',
  'shell_command'
])
const WORKDIR_FIELDS = ['cwd', 'workdir', 'working_directory', 'workingDirectory'] as const
const PATCH_BEGIN = '*** Begin Patch'
const PATCH_END_LINE = '\n*** End Patch'
const CD_COMMANDS = new Set(['cd', 'pushd', 'chdir', 'set-location', 'sl'])
const PS_CD_COMMANDS = new Set(['set-location', 'sl'])
const PS_SHELLS = new Set(['powershell', 'pwsh', 'cmd'])
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])

/** Extracts the pipeline suffix feeding an envelope into its own `| ... apply_patch` stage. */
function pipedApplySegment(
  afterEnd: string,
  openQuote: "'" | '"' | null,
  literalBackslash: boolean
): string | null {
  let quote: "'" | '"' | null = openQuote
  let pipeStart = -1
  let hasPipeContent = false
  let parenDepth = 0
  let atWordStart = openQuote === null
  let i = 0
  for (; i < afterEnd.length; i++) {
    const ch = afterEnd[i]!
    if (quote) {
      if (!literalBackslash && quote === '"' && ch === '\\' && i + 1 < afterEnd.length) {
        i++
      } else if (ch === quote) {
        quote = null
        atWordStart = false
      }
      continue
    }
    if (!literalBackslash && ch === '\\' && i + 1 < afterEnd.length) {
      i++
      atWordStart = false
      hasPipeContent ||= pipeStart !== -1
    } else if (ch === '#' && atWordStart) {
      if (parenDepth === 0) {
        break
      }
      while (i + 1 < afterEnd.length && afterEnd[i + 1] !== '\n') {
        i++
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
      atWordStart = false
      hasPipeContent ||= pipeStart !== -1
    } else if (ch === '(') {
      parenDepth++
      atWordStart = true
      hasPipeContent ||= pipeStart !== -1
    } else if (ch === ')') {
      if (parenDepth === 0) {
        break
      }
      parenDepth--
      atWordStart = true
    } else if (ch === '|') {
      atWordStart = true
      if (afterEnd[i + 1] === '|') {
        if (parenDepth === 0) {
          break
        }
        i++
      } else if (parenDepth === 0 && pipeStart === -1) {
        pipeStart = i + 1
        hasPipeContent = false
      }
    } else if (ch === ';' || ch === '\n' || ch === '\r' || ch === '&') {
      atWordStart = true
      if (parenDepth > 0 || (pipeStart !== -1 && ch === '\n' && !hasPipeContent)) {
        continue
      }
      break
    } else if (/\s/.test(ch)) {
      atWordStart = true
    } else {
      atWordStart = false
      hasPipeContent ||= pipeStart !== -1
    }
  }
  if (pipeStart === -1) {
    return null
  }
  const piped = afterEnd.slice(pipeStart, i)
  return APPLY_COMMAND.test(piped) ? piped : null
}

type PrefixState = {
  dir: string | null
  invokesApply: boolean
  openQuote: "'" | '"' | null
  literalBackslash: boolean
}

type Frame = { current: string; dirUnknown: boolean; conditionalCd: boolean; listHadCd: boolean }

function evaluateShellPrefix(
  folder: string,
  startDir: string | null,
  snippet: string,
  literalBackslash: boolean,
  depth = 0
): PrefixState {
  const fail: PrefixState = { dir: null, invokesApply: false, openQuote: null, literalBackslash }
  if (depth > 4) {
    return fail
  }
  const { commands, unclosedQuote, unclosedQuotedTail } = splitShellCommands(
    snippet,
    literalBackslash
  )
  let current = startDir ?? folder
  let dirUnknown = startDir === null
  let conditionalCd = false
  let listHadCd = false
  let controlDepth = 0
  const stack: Frame[] = []
  let lastCmd: string | null = null
  let childDirForTail: string | null | undefined
  let applyDir: string | null | undefined
  for (let idx = 0; idx < commands.length; idx++) {
    const { sep, words: rawWords } = commands[idx]!
    const nextSep = commands[idx + 1]?.sep
    if (sep !== '&&' && sep !== '(' && sep !== ')') {
      if (conditionalCd) {
        dirUnknown = true
        conditionalCd = false
      }
      if (sep === '||' && listHadCd) {
        dirUnknown = true
      }
      if (sep === ';' || sep === '&') {
        listHadCd = false
      }
    }
    let words: string[]
    ;({ words, controlDepth } = stripShellControlPrefix(rawWords, controlDepth))
    if (words.length === 0) {
      continue
    }
    const cmd = commandName(words[0]!)
    const isLast = idx === commands.length - 1
    lastCmd = cmd
    childDirForTail = undefined
    if (cmd === '(') {
      stack.push({ current, dirUnknown, conditionalCd, listHadCd })
      conditionalCd = false
      listHadCd = false
    } else if (cmd === ')') {
      const restored = stack.pop()
      if (!restored) {
        return fail
      }
      ;({ current, dirUnknown, conditionalCd, listHadCd } = restored)
    } else if (cmd === 'popd') {
      dirUnknown = true
      listHadCd = true
    } else if (/^[a-z]:$/i.test(cmd) && isWinPathContext(folder)) {
      if (sep === '||' || controlDepth > 0) {
        dirUnknown = true
      } else {
        current = `${cmd}\\`
        dirUnknown = false
        conditionalCd = sep === '&&'
      }
      listHadCd = true
    } else if (cmd === 'env') {
      const parsed = parseEnvCommand(folder, dirUnknown ? null : current, words, literalBackslash)
      if (parsed.subcmd) {
        lastCmd = commandName(parsed.subcmd)
      }
      if (isLast && unclosedQuotedTail !== null) {
        childDirForTail = parsed.dir
      } else if (parsed.subcmd && APPLY_COMMAND.test(parsed.subcmd)) {
        applyDir = parsed.dir
      }
    } else if (CD_COMMANDS.has(cmd)) {
      if (sep === '|' || nextSep === '|' || nextSep === '&') {
        continue
      }
      const target = resolveCdTarget(words, literalBackslash || PS_CD_COMMANDS.has(cmd))
      if (!target || sep === '||' || controlDepth > 0) {
        dirUnknown = true
      } else if (isAbsoluteForContext(folder, target)) {
        current = resolveForContext(folder, folder, target)
        dirUnknown = false
        conditionalCd = sep === '&&'
      } else if (!dirUnknown) {
        current = resolveForContext(folder, current, target)
        if (sep === '&&') {
          conditionalCd = true
        }
      }
      listHadCd = true
    } else if (isApplyInvocation(words, cmd)) {
      applyDir = dirUnknown ? null : current
    }
  }
  if (unclosedQuotedTail !== null) {
    const innerLiteral = lastCmd
      ? PS_SHELLS.has(lastCmd)
        ? true
        : POSIX_SHELLS.has(lastCmd)
          ? false
          : literalBackslash
      : literalBackslash
    const nextStart = childDirForTail !== undefined ? childDirForTail : dirUnknown ? null : current
    const inner = evaluateShellPrefix(
      folder,
      nextStart,
      unclosedQuotedTail,
      innerLiteral,
      depth + 1
    )
    return { ...inner, openQuote: inner.openQuote ?? unclosedQuote }
  }
  if (applyDir !== undefined) {
    return { dir: applyDir, invokesApply: true, openQuote: null, literalBackslash }
  }
  return {
    dir: dirUnknown ? null : current,
    invokesApply: false,
    openQuote: null,
    literalBackslash
  }
}

/** Resolves the effective working directory of a tool call; null when a shell directory change cannot be statically resolved. */
export function toolEffectiveBaseDir(
  toolName: string,
  input: unknown,
  folder: string
): string | null {
  const rec = parseInputRecord(input)
  let baseDir = folder
  if (rec) {
    for (const key of WORKDIR_FIELDS) {
      const explicit = rec[key]
      if (typeof explicit === 'string' && explicit.trim() !== '') {
        baseDir = resolveForContext(folder, folder, explicit.trim())
        break
      }
    }
  }
  if (!COMMAND_PATCH_TOOLS.has(toolName)) {
    return baseDir
  }
  const literalBackslash = isWinPathContext(folder)
  for (const words of shellCommandWordLists(input)) {
    for (const [index, text] of words.entries()) {
      const beginIdx = text.indexOf(PATCH_BEGIN)
      if (beginIdx === -1) {
        continue
      }
      const endIdx = text.indexOf(PATCH_END_LINE, beginIdx)
      if (endIdx === -1) {
        return baseDir
      }
      if (beginIdx === 0 && index > 0 && commandName(words[0]!) === 'env') {
        const parsed = parseEnvCommand(folder, baseDir, words.slice(0, index), literalBackslash)
        if (parsed.subcmd && APPLY_COMMAND.test(parsed.subcmd)) {
          return parsed.dir
        }
      }
      const prefix = evaluateShellPrefix(folder, baseDir, text.slice(0, beginIdx), literalBackslash)
      if (prefix.invokesApply) {
        return prefix.dir
      }
      const piped = pipedApplySegment(
        text.slice(endIdx + PATCH_END_LINE.length),
        prefix.openQuote,
        prefix.literalBackslash
      )
      return piped
        ? evaluateShellPrefix(folder, prefix.dir, piped, prefix.literalBackslash).dir
        : prefix.dir
    }
  }
  return baseDir
}
