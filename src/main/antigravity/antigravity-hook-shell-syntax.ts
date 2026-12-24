import path from 'node:path'
import { quotePowerShellLiteral } from '../../shared/shell/launch/powershell-native-argument'
import {
  quoteCmdDoubleQuoted,
  quotePosixShellUnlessPlain
} from '../../shared/shell/launch/shell-argument-quoting'
import type { HookShellKind, ShellToken } from './antigravity-hook-shell-tokenizer'

export type TextReplacement = { start: number; end: number; text: string }

const URI_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//
const PLAIN_WINDOWS_WORD = /^[A-Za-z0-9_./\\:@-]+$/
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:/
const POSIX_SHELL_C_FLAG = /^-[A-Za-z]*c$/
const POSIX_CONTROL_KEYWORDS = new Set('then else elif do exec time ! if while until'.split(' '))
const WINDOWS_CONTROL_KEYWORDS = new Set(['call', 'else', 'do'])
const SCRIPT_INTERPRETERS = new Set(
  'node python python3 sh bash zsh dash ash ksh mksh ruby perl bun deno'.split(' ')
)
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

export function hasShellExpansion(
  value: string,
  shellKind: HookShellKind,
  parentShell?: HookShellKind
): boolean {
  const check = (kind: HookShellKind): boolean => {
    if (kind === 'windows') {
      return /[%!]/.test(value)
    }
    if (kind === 'powershell') {
      return /[$`]/.test(value)
    }
    return /[$`*?[]/.test(value)
  }
  return (
    check(shellKind) ||
    (parentShell !== undefined && parentShell !== shellKind && check(parentShell))
  )
}

function executableStem(executable: string): string {
  const base = executable.split(/[\\/]/).findLast(Boolean)?.toLowerCase() ?? ''
  return base.endsWith('.exe') ? base.slice(0, -4) : base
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
  return SHELL_EXECUTABLE_KINDS[executableStem(executable)] ?? null
}

export function isScriptInterpreter(executable: string): boolean {
  return SCRIPT_INTERPRETERS.has(executableStem(executable))
}

const INLINE_CODE_FLAG_PATTERNS: Record<string, RegExp> = {
  python: /^-[A-Za-z]*[cm]/,
  python3: /^-[A-Za-z]*[cm]/,
  node: /^(?:--(?:eval|print)(?:=|$)|-[A-Za-z]*[ep])/,
  bun: /^(?:--(?:eval|print)(?:=|$)|-[A-Za-z]*[ep])/,
  ruby: /^-[A-Za-z]*[eE]/,
  perl: /^-[A-Za-z]*[eE]/,
  deno: /^eval$/,
  sh: /^-[A-Za-z]*s$/,
  bash: /^-[A-Za-z]*s$/,
  zsh: /^-[A-Za-z]*s$/,
  dash: /^-[A-Za-z]*s$/,
  ash: /^-[A-Za-z]*s$/,
  ksh: /^-[A-Za-z]*s$/,
  mksh: /^-[A-Za-z]*s$/
}

export function isInlineCodeFlag(executable: string | undefined, token: string): boolean {
  return executable
    ? (INLINE_CODE_FLAG_PATTERNS[executableStem(executable)]?.test(token) ?? false)
    : false
}

export function isShellCommandFlag(flag: string, targetShell: HookShellKind): boolean {
  if (targetShell === 'posix') {
    return POSIX_SHELL_C_FLAG.test(flag)
  }
  const lower = flag.toLowerCase()
  return targetShell === 'windows'
    ? lower === '/c' || lower === '/k'
    : lower === '-command' || lower === '-c' || lower === '/command' || lower === '/c'
}

export function isControlKeyword(value: string, shellKind: HookShellKind): boolean {
  return shellKind === 'windows'
    ? WINDOWS_CONTROL_KEYWORDS.has(value.toLowerCase())
    : shellKind === 'posix' && POSIX_CONTROL_KEYWORDS.has(value)
}

export function quoteShellToken(
  value: string,
  shellKind: HookShellKind,
  needsCallOp = false
): string {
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

export function applyReplacements(
  source: string,
  replacements: readonly TextReplacement[]
): string {
  let output = ''
  let cursor = 0
  for (const rep of replacements) {
    output += source.slice(cursor, rep.start) + rep.text
    cursor = rep.end
  }
  return output + source.slice(cursor)
}

export function pushPathReplacement(
  replacements: TextReplacement[],
  token: ShellToken,
  userConfigDir: string,
  shellKind: HookShellKind,
  platform: NodeJS.Platform,
  needsCallOp = false,
  parentShell?: HookShellKind
): void {
  if (
    isRelativeHookCommandPath(token.value, platform) &&
    !hasShellExpansion(token.value, shellKind, parentShell)
  ) {
    const pathApi = platform === 'win32' ? path.win32 : path.posix
    replacements.push({
      start: token.start,
      end: token.end,
      text: quoteShellToken(pathApi.resolve(userConfigDir, token.value), shellKind, needsCallOp)
    })
  }
}
