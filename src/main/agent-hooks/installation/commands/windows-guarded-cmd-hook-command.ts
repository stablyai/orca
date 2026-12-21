import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { isSafeUnicodeWindowsBatchHookPath, wrapWindowsHookCommand } from './windows-hook-command'

// Strict ASCII drive-letter file path with no spaces, quotes, wildcards, double backslashes,
// trailing slashes, extra colons, or cmd.exe/PowerShell metacharacters.
const SAFE_WINDOWS_CMD_FILE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*[A-Za-z0-9_.~-]+$/
const SAFE_WINDOWS_CMD_EXE_PATH = /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*System32\\cmd\.exe$/i
const SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH =
  /^[A-Za-z]:\\(?:[A-Za-z0-9_.~-]+\\)*\.orca\\agent-hooks\\[A-Za-z0-9_.~-]+$/i
const ORCA_AGENT_HOOKS_SEGMENT = /(?:^|[\\/])\.orca[\\/]agent-hooks[\\/][^\\/\s"']+$/i

const GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2\^>nul \^\|\^\| exit \/b 0\)(?: else \(echo \{\}\))?$/i
// Quoted form from #56312: still Orca-owned, but always repaired (see the builder below).
const LEGACY_QUOTED_GUARDED_CMD_PATTERN =
  /^([^\s;&|<>\r\n"']+)\s+\/d\s+\/v:off\s+\/c\s+"if exist ([^\s;&|<>\r\n"'()^%!]+) \(call ([^\s;&|<>\r\n"'()^%!]+) 2>nul \|\| exit \/b 0\)(?: else \(echo \{\}\))?"$/i

const ENCODED_POWERSHELL_PAYLOAD = /-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i

const SAFE_WINDOWS_ARGV_FILE_PATH =
  /^[A-Za-z]:\\(?:[^\\/"'%&|^()<>!;,=\p{Cc}]+\\)*[^\\/"'%&|^()<>!;,=\p{Cc}]+$/u
const SAFE_WINDOWS_CMD_EXE_FORWARD_PATH = /^[A-Za-z]:\/(?:[A-Za-z0-9_.~-]+\/)*System32\/cmd\.exe$/i
const SAFE_ORCA_MANAGED_WINDOWS_ARGV_PATH =
  /^[A-Za-z]:\\(?:[^\\/"'%&|^()<>!;,=\p{Cc}]+\\)*\.orca\\agent-hooks\\[^\\/"'%&|^()<>!;,=\p{Cc}]+$/iu
const SAFE_WINDOWS_CMD_ARG = /^[A-Za-z0-9_.-]+$/
const CURSOR_PROMPT_FALLBACK = '{"continue":true}'
const CURSOR_PROMPT_WRAPPER_SUFFIX = '\\cursor-before-submit-prompt-hook.cmd'
const PANE_CHECK_SOURCE = `if not defined ORCA_PANE_KEY if not defined ${ORCA_SCRUB_SAFE_PANE_ENV}`
const PATH_TOKEN = '([^\\s;&|<>\\r\\n"\'()^%!]+)'
const ARGV_PATH_TOKEN = "'([^'\"%&|^()<>!;,=\\r\\n]+)'"
const FALLBACK_TOKEN = '(\\{\\}|\\{"continue":true\\})'
const EXE_PREFIX = '([^\\s;&|<>\\r\\n"\']+)\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+'

const buildPanePattern = (p: string, q: string, a: string, g: string, o: string, path: string) =>
  new RegExp(
    `^${p}${q}\\(${PANE_CHECK_SOURCE} (?:exit 0|\\(echo ${FALLBACK_TOKEN}${a} exit 0\\))\\) ${a} if exist ${path} \\(call ${path}(?:\\s+([A-Za-z0-9_.-]+))? 2${g}nul ${o} exit /b 0\\)(?: else \\(echo ${FALLBACK_TOKEN}\\))?${q}$`,
    'i'
  )

const PANE_GUARDED_PATTERNS: readonly [WindowsGuardedCmdQuoting, RegExp][] = [
  ['unquoted', buildPanePattern(EXE_PREFIX, '', '\\^&', '\\^>', '\\^\\|\\^\\|', PATH_TOKEN)],
  ['quoted', buildPanePattern(EXE_PREFIX, '"', '&', '>', '\\|\\|', PATH_TOKEN)],
  [
    'shell-neutral',
    buildPanePattern(
      '([^\\s;&|<>\\r\\n"\']+)\\s+\\/d\\/v:off\\/c\\s+',
      '"',
      '&',
      '>',
      '\\|\\|',
      PATH_TOKEN
    )
  ],
  [
    'argv',
    buildPanePattern(
      "'([^\\s;&|<>\\r\\n\"']+)'\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+",
      '',
      '&',
      '>',
      '\\|\\|',
      ARGV_PATH_TOKEN
    )
  ],
  ['cmd-inline', buildPanePattern('()', '', '&', '>', '\\|\\|', PATH_TOKEN)]
]

export type WindowsGuardedCmdQuoting =
  | 'unquoted'
  | 'quoted'
  | 'shell-neutral'
  | 'argv'
  | 'cmd-inline'

export type ParsedWindowsGuardedCmd = {
  scriptPath: string
  args: string[]
  quoting: WindowsGuardedCmdQuoting
  hasPaneGuard: boolean
}

function resolveSafeWindowsCmdExe(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidate = getSystem32ExePath('cmd.exe', env)
  return SAFE_WINDOWS_CMD_EXE_PATH.test(candidate) ? candidate : null
}

const isAllowedNonEmptyJsonFallback = (
  q: WindowsGuardedCmdQuoting,
  p: string,
  fb: string
): boolean =>
  (q === 'quoted' || q === 'cmd-inline') &&
  fb === CURSOR_PROMPT_FALLBACK &&
  p.toLowerCase().endsWith(CURSOR_PROMPT_WRAPPER_SUFFIX)

export type CmdGuardOptions = {
  args?: readonly string[]
  fallbackStdout?: string
  fallbackJsonObject?: boolean
  allowJsonObjectFallback?: boolean
  quoting?: WindowsGuardedCmdQuoting
  env?: NodeJS.ProcessEnv
}

function resolveCmdFallbackLiteral(
  quoting: WindowsGuardedCmdQuoting,
  scriptPath: string,
  options: CmdGuardOptions
): string | null | undefined {
  const fb = options.fallbackStdout
  if (fb === undefined) {
    return options.fallbackJsonObject ? '{}' : undefined
  }
  return fb === '{}' || isAllowedNonEmptyJsonFallback(quoting, scriptPath, fb)
    ? fb
    : options.allowJsonObjectFallback
      ? '{}'
      : null
}

/** Wraps a cmd-safe drive-letter `.cmd`/`.exe` path in a pane-and-existence guard. */
export function buildWindowsGuardedCmdHookCommand(
  scriptPath: string,
  options: CmdGuardOptions = {}
): string | null {
  const quoting = options.quoting ?? 'unquoted'
  const pathValid = (
    quoting === 'argv' ? SAFE_WINDOWS_ARGV_FILE_PATH : SAFE_WINDOWS_CMD_FILE_PATH
  ).test(scriptPath)
  const args = options.args ?? []
  const cmdFallback = pathValid ? resolveCmdFallbackLiteral(quoting, scriptPath, options) : null
  if (
    !pathValid ||
    args.length > 1 ||
    args.some((a) => !SAFE_WINDOWS_CMD_ARG.test(a)) ||
    cmdFallback === null
  ) {
    return null
  }
  const elseClause = cmdFallback ? ` else (echo ${cmdFallback})` : ''
  const paneExit = cmdFallback ? `(echo ${cmdFallback}& exit 0)` : 'exit 0'
  const callTarget = args.length > 0 ? `${scriptPath} ${args.join(' ')}` : scriptPath
  if (quoting === 'cmd-inline') {
    return `(${PANE_CHECK_SOURCE} ${paneExit}) & if exist ${scriptPath} (call ${callTarget} 2>nul || exit /b 0)${elseClause}`
  }
  const cmdExe = resolveSafeWindowsCmdExe(options.env)
  if (cmdExe === null) {
    return null
  }
  if (quoting === 'unquoted') {
    const unquotedExit = cmdFallback ? `(echo ${cmdFallback}^& exit 0)` : 'exit 0'
    return `${cmdExe} /d /v:off /c (${PANE_CHECK_SOURCE} ${unquotedExit}) ^& if exist ${scriptPath} (call ${callTarget} 2^>nul ^|^| exit /b 0)${elseClause}`
  }
  if (quoting === 'argv') {
    const argvTarget = args.length > 0 ? `'${scriptPath}' ${args.join(' ')}` : `'${scriptPath}'`
    return `'${cmdExe}' /d /v:off /c (${PANE_CHECK_SOURCE} ${paneExit}) & if exist '${scriptPath}' (call ${argvTarget} 2>nul || exit /b 0)${elseClause}`
  }
  const inner = `(${PANE_CHECK_SOURCE} ${paneExit}) & if exist ${scriptPath} (call ${callTarget} 2>nul || exit /b 0)${elseClause}`
  return quoting === 'shell-neutral'
    ? `${cmdExe.replaceAll('\\', '/')} /d/v:off/c "${inner}"`
    : `${cmdExe} /d /v:off /c "${inner}"`
}

/** Prefixes a PowerShell fallback with an outer `cmd.exe` pane guard so non-pane calls never spawn PowerShell. */
export function buildCmdInlinePaneGuardPrefix(fallbackStdout?: string): string {
  const paneExit =
    fallbackStdout === '{}' || fallbackStdout === CURSOR_PROMPT_FALLBACK
      ? `(echo ${fallbackStdout}& exit 0)`
      : 'exit 0'
  return `(${PANE_CHECK_SOURCE} ${paneExit}) & `
}

/** Registers a fail-open Windows batch hook command with encoded PowerShell fallback for unsafe paths. */
export function wrapWindowsGuardedBatchHookCommand(
  scriptPath: string,
  options: Omit<CmdGuardOptions, 'quoting'> & {
    hookEnv?: Record<string, string>
    stdinMayStayOpen?: boolean
    quoting?: WindowsGuardedCmdQuoting | 'encoded-only'
    utf8?: boolean
  } = {}
): string {
  const cmdCommand =
    options.quoting === 'encoded-only'
      ? null
      : buildWindowsGuardedCmdHookCommand(scriptPath, { ...options, quoting: options.quoting })
  if (cmdCommand !== null) {
    return cmdCommand
  }
  const encoded = wrapWindowsHookCommand(scriptPath, options.hookEnv ?? {}, {
    args: options.args,
    useProcessPolicyEnvironment:
      /\.exe$/i.test(scriptPath) || isSafeUnicodeWindowsBatchHookPath(scriptPath),
    fallbackStdout: options.fallbackStdout,
    stdinMayStayOpen: options.stdinMayStayOpen,
    utf8: options.utf8
  })
  return options.quoting === 'cmd-inline'
    ? `${buildCmdInlinePaneGuardPrefix(options.fallbackStdout)}${encoded}`
    : encoded
}

function matchGuardedCmdScriptPath(command: string, pattern: RegExp): string | null {
  const match = command.match(pattern)
  if (!match) {
    return null
  }
  const [, cmdExe, checkPath, callPath] = match
  if (
    !SAFE_WINDOWS_CMD_EXE_PATH.test(cmdExe) ||
    checkPath !== callPath ||
    !SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH.test(checkPath)
  ) {
    return null
  }
  return checkPath
}

function matchPaneGuardedCmd(
  command: string,
  pattern: RegExp,
  quoting: WindowsGuardedCmdQuoting
): ParsedWindowsGuardedCmd | null {
  const match = command.match(pattern)
  if (!match) {
    return null
  }
  const [, cmdExe, paneFallback, checkPath, callPath, arg, elseFallback] = match
  const exeValid =
    quoting === 'cmd-inline'
      ? cmdExe === ''
      : (quoting === 'shell-neutral'
          ? SAFE_WINDOWS_CMD_EXE_FORWARD_PATH
          : SAFE_WINDOWS_CMD_EXE_PATH
        ).test(cmdExe)
  const pathValid = (
    quoting === 'argv' ? SAFE_ORCA_MANAGED_WINDOWS_ARGV_PATH : SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH
  ).test(checkPath)
  const fallbackValid =
    paneFallback === elseFallback &&
    (paneFallback === undefined ||
      paneFallback === '{}' ||
      isAllowedNonEmptyJsonFallback(quoting, checkPath, paneFallback))
  return exeValid && fallbackValid && checkPath === callPath && pathValid
    ? { scriptPath: checkPath, args: arg ? [arg] : [], quoting, hasPaneGuard: true }
    : null
}

/** Recovers script path, args, and guard form when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommandDetails(
  command: string
): ParsedWindowsGuardedCmd | null {
  const trimmed = command.trim()
  for (const [quoting, pattern] of PANE_GUARDED_PATTERNS) {
    const parsed = matchPaneGuardedCmd(trimmed, pattern, quoting)
    if (parsed !== null) {
      return parsed
    }
  }
  const legacyCaret = matchGuardedCmdScriptPath(trimmed, GUARDED_CMD_PATTERN)
  if (legacyCaret !== null) {
    return { scriptPath: legacyCaret, args: [], quoting: 'unquoted', hasPaneGuard: false }
  }
  const legacyQuoted = matchGuardedCmdScriptPath(trimmed, LEGACY_QUOTED_GUARDED_CMD_PATTERN)
  return legacyQuoted !== null
    ? { scriptPath: legacyQuoted, args: [], quoting: 'quoted', hasPaneGuard: false }
    : null
}

/** Recovers the guarded script path only when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommand(command: string): string | null {
  return parseWindowsGuardedCmdHookCommandDetails(command)?.scriptPath ?? null
}

function isSafeEncodedPowerShellGuard(command: string): boolean {
  const match = command.match(ENCODED_POWERSHELL_PAYLOAD)
  if (!match) {
    return false
  }
  try {
    const decoded = Buffer.from(match[1], 'base64').toString('utf16le')
    return (
      new RegExp(`\\$env:ORCA_PANE_KEY\\s+-or\\s+\\$env:${ORCA_SCRUB_SAFE_PANE_ENV}`, 'i').test(
        decoded
      ) &&
      /Test-Path\s+-LiteralPath/i.test(decoded) &&
      !/ReadToEnd\s*\(/i.test(decoded)
    )
  } catch {
    return false
  }
}

/**
 * True when an already-matched managed Windows command points into Orca's `.orca/agent-hooks`
 * directory and lacks a non-hanging missing-script guard that agy can launch (so startup refresh
 * should repair it even after `~/.orca/agent-hooks` has been removed).
 */
export function shouldRepairOrphanedWindowsHookCommand(command: string): boolean {
  const trimmed = command.trim()
  const parsed = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (parsed !== null) {
    return !(parsed.hasPaneGuard && parsed.quoting === 'unquoted')
  }
  if (isSafeEncodedPowerShellGuard(trimmed)) {
    return false
  }
  const encodedMatch = trimmed.match(ENCODED_POWERSHELL_PAYLOAD)
  if (encodedMatch) {
    try {
      const decoded = Buffer.from(encodedMatch[1], 'base64').toString('utf16le')
      return /[\\/]\.orca[\\/]agent-hooks[\\/]/i.test(decoded)
    } catch {
      return false
    }
  }
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
      ? trimmed.slice(1, -1)
      : trimmed
  return ORCA_AGENT_HOOKS_SEGMENT.test(unquoted)
}
