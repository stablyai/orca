import path from 'node:path'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'
import {
  quoteCmdDoubleQuoted,
  quotePosixShell,
  quotePosixShellUnlessPlain
} from '../../shared/shell/launch/shell-argument-quoting'
import {
  decodePosixDoubleQuoted,
  tokenizeShellCommand,
  type HookShellKind,
  type ShellToken
} from './antigravity-hook-shell-tokenizer'

export type { HookShellKind } from './antigravity-hook-shell-tokenizer'

const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const FLAG_RELATIVE_PATH = /^(--?[A-Za-z0-9_-]+=)(\.\.?[/\\].*)$/
const PLAIN_WINDOWS_WORD = /^[A-Za-z0-9_./\\:@-]+$/
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/
const POSIX_SHELL_C_FLAG = /^-[A-Za-z]*c$/
const POSIX_CONTROL_KEYWORDS = new Set('then else elif do exec time ! if while until'.split(' '))
const WINDOWS_CONTROL_KEYWORDS = new Set(['call', 'else', 'do'])
const SHELL_EXECUTABLE_KINDS: Record<string, HookShellKind> = {
  sh: 'posix',
  bash: 'posix',
  zsh: 'posix',
  dash: 'posix',
  ash: 'posix',
  ksh: 'posix',
  mksh: 'posix',
  cmd: 'windows',
  powershell: 'powershell',
  pwsh: 'powershell'
}

type TextReplacement = { start: number; end: number; text: string }

function isExplicitRelativePath(value: string): boolean {
  return /^\.\.?[/\\]/.test(value)
}

function resolveRelativeArg(
  value: string,
  userConfigDir: string,
  platform: NodeJS.Platform,
  quote: (resolved: string) => string
): string | null {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  if (isExplicitRelativePath(value)) {
    return quote(pathApi.resolve(userConfigDir, value))
  }
  const flagMatch = FLAG_RELATIVE_PATH.exec(value)
  return flagMatch
    ? `${flagMatch[1]!}${quote(pathApi.resolve(userConfigDir, flagMatch[2]!))}`
    : null
}

export function isRelativeHookCommandPath(value: string, platform: NodeJS.Platform): boolean {
  if (!value || /^[~$%]/.test(value) || URI_SCHEME.test(value)) {
    return false
  }
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  if (pathApi.isAbsolute(value) || (platform === 'win32' && WINDOWS_DRIVE_PREFIX.test(value))) {
    return false
  }
  return platform === 'win32' ? /[/\\]/.test(value) : value.includes('/')
}

export function detectShellKindForExecutable(executable: string): HookShellKind | null {
  const base = executable.split(/[\\/]/).findLast(Boolean)?.toLowerCase() ?? ''
  return SHELL_EXECUTABLE_KINDS[base.endsWith('.exe') ? base.slice(0, -4) : base] ?? null
}

function isShellCommandFlag(flag: string, targetShell: HookShellKind): boolean {
  if (targetShell === 'posix') {
    return POSIX_SHELL_C_FLAG.test(flag)
  }
  const lower = flag.toLowerCase()
  return targetShell === 'windows'
    ? lower === '/c' || lower === '/k'
    : lower === '-command' || lower === '-c' || lower === '/command' || lower === '/c'
}

function isControlKeyword(value: string, shellKind: HookShellKind): boolean {
  return shellKind === 'windows'
    ? WINDOWS_CONTROL_KEYWORDS.has(value.toLowerCase())
    : shellKind === 'posix' && POSIX_CONTROL_KEYWORDS.has(value)
}

function quoteShellToken(value: string, shellKind: HookShellKind, needsCallOp = false): string {
  if (shellKind === 'posix') {
    return quotePosixShellUnlessPlain(value)
  }
  if (PLAIN_WINDOWS_WORD.test(value)) {
    return value
  }
  if (shellKind === 'powershell') {
    const literal = quotePowerShellLiteral(value)
    return needsCallOp ? `& ${literal}` : literal
  }
  return quoteCmdDoubleQuoted(value)
}

function applyReplacements(source: string, replacements: readonly TextReplacement[]): string {
  let output = ''
  let cursor = 0
  for (const rep of replacements) {
    output += source.slice(cursor, rep.start) + rep.text
    cursor = rep.end
  }
  return output + source.slice(cursor)
}

function rewritePosixDoubleQuotedInner(
  rawInner: string,
  userConfigDir: string,
  platform: NodeJS.Platform
): { value: string; changed: boolean } {
  const decoded = decodePosixDoubleQuoted(rawInner)
  const reps = collectShellCommandReplacements(decoded.value, userConfigDir, 'posix', platform)
  if (reps.length === 0) {
    return { value: rawInner, changed: false }
  }
  const mapped = reps.map((rep) => ({
    start: decoded.charStarts[rep.start]!,
    end: decoded.charEnds[rep.end - 1]!,
    text: rep.text.replace(/["$`\\]/g, '\\$&')
  }))
  return { value: applyReplacements(rawInner, mapped), changed: true }
}

function rewriteNestedShellToken(
  command: string,
  token: ShellToken,
  targetShell: HookShellKind,
  userConfigDir: string,
  platform: NodeJS.Platform
): TextReplacement | null {
  if (
    targetShell === 'posix' &&
    token.quote === 'double' &&
    token.innerStart !== undefined &&
    token.innerEnd !== undefined
  ) {
    const rewritten = rewritePosixDoubleQuotedInner(
      command.slice(token.innerStart, token.innerEnd),
      userConfigDir,
      platform
    )
    return rewritten.changed
      ? { start: token.start, end: token.end, text: `"${rewritten.value}"` }
      : null
  }
  const inner = rewriteShellCommandRelativePaths(token.value, userConfigDir, targetShell, platform)
  if (!inner.changed) {
    return null
  }
  if (targetShell === 'posix') {
    return { start: token.start, end: token.end, text: quotePosixShell(inner.value) }
  }
  if (targetShell === 'powershell') {
    const text =
      token.quote === 'single'
        ? quotePowerShellLiteral(inner.value)
        : `"${inner.value.replace(/(\\*)"/g, '$1$1\\"')}"`
    return { start: token.start, end: token.end, text }
  }
  // cmd.exe /c strips a single outermost pair of quotes without un-doubling inner quotes.
  return { start: token.start, end: token.end, text: `"${inner.value}"` }
}

function collectShellCommandReplacements(
  command: string,
  userConfigDir: string,
  shellKind: HookShellKind,
  platform: NodeJS.Platform
): TextReplacement[] {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const tokens = tokenizeShellCommand(command, shellKind)
  const replacements: TextReplacement[] = []
  let atCommandStart = true
  let hasPowerShellCallOp = false
  let activeShell: HookShellKind | null = null
  let previousArg: string | null = null

  for (const token of tokens) {
    if (token.isOperator) {
      if (token.resetsCommand) {
        hasPowerShellCallOp = atCommandStart && Boolean(token.isPowerShellCallOp)
        atCommandStart = true
        activeShell = null
        previousArg = null
      }
      continue
    }
    if (atCommandStart) {
      if (shellKind === 'posix' && ENV_ASSIGNMENT.test(token.value)) {
        continue
      }
      if (shellKind === 'powershell' && token.value === '.' && token.quote === 'none') {
        hasPowerShellCallOp = true
        continue
      }
      if (token.quote === 'none' && isControlKeyword(token.value, shellKind)) {
        continue
      }
      const needsCallOp = shellKind === 'powershell' && !hasPowerShellCallOp
      atCommandStart = false
      hasPowerShellCallOp = false
      activeShell = detectShellKindForExecutable(token.value)
      previousArg = token.value
      if (isRelativeHookCommandPath(token.value, platform)) {
        replacements.push({
          start: token.start,
          end: token.end,
          text: quoteShellToken(pathApi.resolve(userConfigDir, token.value), shellKind, needsCallOp)
        })
      }
      continue
    }
    if (
      activeShell !== null &&
      previousArg !== null &&
      isShellCommandFlag(previousArg, activeShell)
    ) {
      const replacement = rewriteNestedShellToken(
        command,
        token,
        activeShell,
        userConfigDir,
        platform
      )
      if (replacement) {
        replacements.push(replacement)
      }
    } else {
      const text = resolveRelativeArg(token.value, userConfigDir, platform, (resolved) =>
        quoteShellToken(resolved, shellKind)
      )
      if (text !== null) {
        replacements.push({ start: token.start, end: token.end, text })
      }
    }
    previousArg = token.value
  }

  return replacements
}

export function rewriteShellCommandRelativePaths(
  command: string,
  userConfigDir: string,
  shellKind: HookShellKind,
  platform: NodeJS.Platform
): { value: string; changed: boolean } {
  const replacements = collectShellCommandReplacements(command, userConfigDir, shellKind, platform)
  if (replacements.length === 0) {
    return { value: command, changed: false }
  }
  return { value: applyReplacements(command, replacements), changed: true }
}

export function rewriteExecArgsRelativePaths(
  args: readonly unknown[],
  userConfigDir: string,
  platform: NodeJS.Platform,
  commandExecutable?: string
): { value: unknown[]; changed: boolean } {
  const pathApi = platform === 'win32' ? path.win32 : path.posix
  const activeShell = commandExecutable ? detectShellKindForExecutable(commandExecutable) : null
  let changed = false
  let previous: string | null = null
  const next = args.map((item) => {
    if (typeof item !== 'string') {
      previous = null
      return item
    }
    const prev = previous
    previous = item
    if (activeShell !== null && prev !== null && isShellCommandFlag(prev, activeShell)) {
      if (
        activeShell === 'windows' &&
        !/[\s&|;()<>^]/.test(item) &&
        isRelativeHookCommandPath(item, platform)
      ) {
        changed = true
        return pathApi.resolve(userConfigDir, item)
      }
      const rewritten = rewriteShellCommandRelativePaths(item, userConfigDir, activeShell, platform)
      if (rewritten.changed) {
        changed = true
        return rewritten.value
      }
      return item
    }
    const rewrittenArg = resolveRelativeArg(item, userConfigDir, platform, (resolved) => resolved)
    if (rewrittenArg !== null) {
      changed = true
      return rewrittenArg
    }
    return item
  })
  return { value: next, changed }
}
