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
const CMD_IF_CMP_OPS = new Set(['==', 'equ', 'neq', 'lss', 'leq', 'gtr', 'geq'])
const CMD_IF_SKIP_ONE = new Set(['errorlevel', 'defined', 'cmdextversion'])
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

export type CmdIfStage = 'head' | 'exist-path' | 'skip-one' | 'cmp-op' | null

function findUnquotedDoubleEquals(raw: string): 'none' | 'trailing' | 'inline' {
  let inDouble = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === '"') {
      if (inDouble && raw[i + 1] === '"') {
        i += 1
      } else {
        inDouble = !inDouble
      }
      continue
    }
    if (!inDouble && ch === '=' && raw[i + 1] === '=') {
      return i + 2 === raw.length ? 'trailing' : 'inline'
    }
  }
  return 'none'
}

export function advanceCmdIfStage(
  stage: 'head' | 'cmp-op',
  token: ShellToken,
  rawToken: string
): { next: CmdIfStage; resetCommand: boolean } {
  const lower = token.value.toLowerCase()
  if (stage === 'head') {
    if (token.quote === 'none') {
      if (lower === 'exist') {
        return { next: 'exist-path', resetCommand: false }
      }
      if (CMD_IF_SKIP_ONE.has(lower)) {
        return { next: 'skip-one', resetCommand: false }
      }
      if (lower === '/i' || lower === 'not') {
        return { next: 'head', resetCommand: false }
      }
      const eq = findUnquotedDoubleEquals(rawToken)
      if (eq !== 'none') {
        return eq === 'trailing'
          ? { next: 'skip-one', resetCommand: false }
          : { next: null, resetCommand: true }
      }
    }
    return { next: 'cmp-op', resetCommand: false }
  }
  if (token.quote === 'none' && CMD_IF_CMP_OPS.has(lower)) {
    return { next: 'skip-one', resetCommand: false }
  }
  if (token.quote === 'none' && rawToken.startsWith('==')) {
    return { next: null, resetCommand: true }
  }
  return { next: null, resetCommand: false }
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

export function executableStem(executable: string): string {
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

const PS_DOUBLE_ESCAPES: Record<string, string> = {
  '"': '"',
  '`': '`',
  $: '$',
  0: '\0',
  a: '\u0007',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v'
}

export function decodePowerShellDoubleQuoted(rawInner: string): {
  value: string
  charStarts: number[]
  charEnds: number[]
} {
  let value = ''
  const charStarts: number[] = []
  const charEnds: number[] = []
  let index = 0
  while (index < rawInner.length) {
    const ch = rawInner[index]!
    const next = rawInner[index + 1]
    if (ch === '"' && next === '"') {
      value += '"'
      charStarts.push(index)
      charEnds.push(index + 2)
      index += 2
      continue
    }
    if (
      ch === '`' &&
      next !== undefined &&
      next !== 'e' &&
      !(next === 'u' && rawInner[index + 2] === '{')
    ) {
      value += Object.hasOwn(PS_DOUBLE_ESCAPES, next) ? PS_DOUBLE_ESCAPES[next]! : next
      charStarts.push(index)
      charEnds.push(index + 2)
      index += 2
      continue
    }
    value += ch
    charStarts.push(index)
    charEnds.push(index + 1)
    index += 1
  }
  return { value, charStarts, charEnds }
}

export function hasActiveParentInterpolation(
  rawToken: string,
  parentShell: 'posix' | 'powershell'
): boolean {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < rawToken.length; i += 1) {
    const ch = rawToken[i]!
    const next = rawToken[i + 1]
    if (inSingle) {
      if (ch === "'") {
        if (parentShell === 'powershell' && next === "'") {
          i += 1
        } else {
          inSingle = false
        }
      }
      continue
    }
    if (parentShell === 'posix' && ch === '\\' && next !== undefined) {
      i += 1
      continue
    }
    if (parentShell === 'powershell' && ch === '`' && next !== undefined) {
      i += 1
      continue
    }
    if (inDouble && ch === '"') {
      if (parentShell === 'powershell' && next === '"') {
        i += 1
      } else {
        inDouble = false
      }
      continue
    }
    if (!inDouble && ch === "'") {
      inSingle = true
      continue
    }
    if (!inDouble && ch === '"') {
      inDouble = true
      continue
    }
    if (ch === '$' || (parentShell === 'posix' && ch === '`')) {
      return true
    }
  }
  return false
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
