// Resolves the effective working directory of a completed tool call (including explicit cwd/workdir
// fields and directory changes preceding a shell-invoked apply_patch envelope).
import { isAbsolute, resolve, win32 } from 'node:path'
import {
  APPLY_COMMAND,
  pipedApplySegment,
  splitShellCommands,
  staticShellPath
} from './bot-turn-shell-lex'

const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|^\\\\/
const COMMAND_PATCH_TOOLS = new Set([
  'exec',
  'shell',
  'local_shell',
  'exec_command',
  'shell_command'
])
const WORKDIR_FIELDS = ['cwd', 'workdir', 'working_directory', 'workingDirectory'] as const
const COMMAND_FIELDS = ['input', 'command', 'cmd', 'patch', 'arguments', 'script'] as const
const PATCH_BEGIN = '*** Begin Patch'
const PATCH_END_LINE = '\n*** End Patch'
const CD_COMMANDS = new Set(['cd', 'pushd', 'chdir', 'set-location', 'sl'])
const PS_CD_COMMANDS = new Set(['set-location', 'sl'])
const PS_SHELLS = new Set(['powershell', 'pwsh', 'cmd'])
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const CD_FLAGS = new Set(['-L', '-P', '-e', '-n'])
const ENV_ASSIGN = /^[A-Za-z_]\w*=/
const ENV_VALUE_FLAGS = new Set(['-u', '--unset', '-S', '--split-string', '--argv0'])
const ENV_NO_VALUE_FLAGS = new Set(['-i', '--ignore-environment', '-0', '--null', '-v', '--debug'])

export const isWinPathContext = (folder: string): boolean =>
  process.platform === 'win32' || WINDOWS_PATH.test(folder)

export const isAbsoluteForContext = (folder: string, filePath: string): boolean =>
  isWinPathContext(folder) ? win32.isAbsolute(filePath) : isAbsolute(filePath)

const resolveForContext = (folder: string, baseDir: string, filePath: string): string =>
  isWinPathContext(folder) ? win32.resolve(baseDir, filePath) : resolve(baseDir, filePath)

const commandName = (word: string): string =>
  word
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase()

const isApplyInvocation = (words: readonly string[], cmd: string): boolean =>
  APPLY_COMMAND.test(words[0]!) ||
  ((cmd === 'command' || cmd === 'exec') && words[1] !== undefined && APPLY_COMMAND.test(words[1]!))

function parseInputRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  if (typeof input !== 'string' || !input.trimStart().startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(input)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function resolveCdTarget(words: readonly string[], literalBackslash: boolean): string | null {
  let ignoreOptions = false
  const targets: string[] = []
  for (let i = 1; i < words.length; i++) {
    const arg = words[i]!
    if (!ignoreOptions && arg === '--') {
      ignoreOptions = true
    } else if (!ignoreOptions && CD_FLAGS.has(arg)) {
      continue
    } else if (
      !ignoreOptions &&
      (arg.toLowerCase() === '-path' || arg.toLowerCase() === '-literalpath')
    ) {
      if (i + 1 < words.length) {
        targets.push(words[++i]!)
      }
    } else if (!arg.startsWith('<') && !arg.startsWith('>')) {
      targets.push(arg)
    }
  }
  return targets.length === 1 ? staticShellPath(targets[0]!, literalBackslash) : null
}

function parseEnvCommand(
  folder: string,
  startDir: string,
  words: readonly string[],
  literalBackslash: boolean
): { dir: string | null; subcmd: string | null } {
  let current = startDir
  for (let i = 1; i < words.length; i++) {
    const arg = words[i]!
    if (arg === '--') {
      return { dir: current, subcmd: words[i + 1] ?? null }
    }
    const raw =
      arg === '-C' || arg === '--chdir'
        ? (words[++i] ?? '')
        : arg.startsWith('--chdir=')
          ? arg.slice('--chdir='.length)
          : arg.startsWith('-C') && arg.length > 2
            ? arg.slice(2)
            : null
    if (raw !== null) {
      const target = staticShellPath(raw, literalBackslash)
      if (!target) {
        return { dir: null, subcmd: null }
      }
      current = resolveForContext(folder, current, target)
    } else if (ENV_VALUE_FLAGS.has(arg)) {
      i++
    } else if (
      ENV_NO_VALUE_FLAGS.has(arg) ||
      ENV_ASSIGN.test(arg) ||
      arg.startsWith('--unset=') ||
      arg.startsWith('--argv0=') ||
      arg.startsWith('--split-string=')
    ) {
      continue
    } else if (arg.startsWith('-')) {
      if (arg.includes('C')) {
        return { dir: null, subcmd: null }
      }
    } else if (commandName(arg) !== 'env') {
      return { dir: current, subcmd: arg }
    }
  }
  return { dir: current, subcmd: null }
}

type PrefixState = {
  dir: string | null
  invokesApply: boolean
  openQuote: "'" | '"' | null
  literalBackslash: boolean
}

function evaluateShellPrefix(
  folder: string,
  startDir: string,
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
  let current = startDir
  const subshellStack: string[] = []
  let lastCmd: string | null = null
  let childDirForTail: string | null = null
  let applyDir: string | null | undefined
  for (let idx = 0; idx < commands.length; idx++) {
    const rawWords = commands[idx]!
    const firstIdx = rawWords.findIndex((word) => !ENV_ASSIGN.test(word))
    if (firstIdx === -1) {
      continue
    }
    const words = rawWords.slice(firstIdx)
    const cmd = commandName(words[0]!)
    const isLast = idx === commands.length - 1
    lastCmd = cmd
    childDirForTail = null
    if (cmd === '(') {
      subshellStack.push(current)
    } else if (cmd === ')') {
      const restored = subshellStack.pop()
      if (restored === undefined) {
        return fail
      }
      current = restored
    } else if (cmd === 'popd') {
      return fail
    } else if (/^[a-z]:$/i.test(cmd) && isWinPathContext(folder)) {
      current = `${cmd}\\`
    } else if (cmd === 'env') {
      // `env -C` only scopes its child process; never persist it into `current`.
      const parsed = parseEnvCommand(folder, current, words, literalBackslash)
      if (parsed.subcmd) {
        lastCmd = commandName(parsed.subcmd)
      }
      if (isLast && unclosedQuotedTail !== null) {
        if (!parsed.dir) {
          return fail
        }
        childDirForTail = parsed.dir
      } else if (parsed.subcmd && APPLY_COMMAND.test(parsed.subcmd)) {
        applyDir = parsed.dir
      }
    } else if (CD_COMMANDS.has(cmd)) {
      const target = resolveCdTarget(words, literalBackslash || PS_CD_COMMANDS.has(cmd))
      if (!target) {
        return fail
      }
      current = resolveForContext(folder, current, target)
    } else if (isApplyInvocation(words, cmd)) {
      applyDir = current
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
    const inner = evaluateShellPrefix(
      folder,
      childDirForTail ?? current,
      unclosedQuotedTail,
      innerLiteral,
      depth + 1
    )
    return { ...inner, openQuote: inner.openQuote ?? unclosedQuote }
  }
  return applyDir !== undefined
    ? { dir: applyDir, invokesApply: true, openQuote: null, literalBackslash }
    : { dir: current, invokesApply: false, openQuote: null, literalBackslash }
}

function shellCommandWordLists(input: unknown): string[][] {
  if (typeof input === 'string') {
    const parsed = parseInputRecord(input)
    return parsed ? shellCommandWordLists(parsed) : [[input]]
  }
  const rec = parseInputRecord(input)
  if (!rec) {
    return []
  }
  return COMMAND_FIELDS.flatMap((key) => {
    const val = rec[key]
    if (typeof val === 'string') {
      return [[val]]
    }
    if (Array.isArray(val)) {
      const words = val.filter((entry): entry is string => typeof entry === 'string')
      return words.length > 0 ? [words] : []
    }
    return []
  })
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
      if (prefix.dir === null || prefix.invokesApply) {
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
