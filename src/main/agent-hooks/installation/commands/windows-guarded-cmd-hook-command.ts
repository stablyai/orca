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

const ENCODED_POWERSHELL_PAYLOAD = /-EncodedCommand\s+([A-Za-z0-9+/=]+)"?$/i

const SAFE_ARGV_PATH = /^[A-Za-z]:\\(?:[^\\/"'%&|^()<>!;,=\p{Cc}]+\\)*[^\\/"'%&|^()<>!;,=\p{Cc}]+$/u
const SAFE_FWD_CMD_EXE = /^[A-Za-z]:\/(?:[A-Za-z0-9_.~-]+\/)*System32\/cmd\.exe$/i
const SAFE_ORCA_ARGV_PATH =
  /^[A-Za-z]:\\(?:[^\\/"'%&|^()<>!;,=\p{Cc}]+\\)*\.orca\\agent-hooks\\[^\\/"'%&|^()<>!;,=\p{Cc}]+$/iu
const SAFE_CMD_ARG = /^[A-Za-z0-9_.-]+$/
const CURSOR_PROMPT_FB = '{"continue":true}'
const CURSOR_PROMPT_SUFFIX = '\\cursor-before-submit-prompt-hook.cmd'
const PANE_CHECK = `if not defined ORCA_PANE_KEY if not defined ${ORCA_SCRUB_SAFE_PANE_ENV}`
const PATH_TOK = '([^\\s;&|<>\\r\\n"\'()^%!]+)'
const ARGV_TOK = "'([^'\"%&|^()<>!;,=\\r\\n]+)'"
const FB_TOK = '(\\{\\}|\\{"continue":true\\})'
const EXE_PRE = '([^\\s;&|<>\\r\\n"\']+)\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+'
const mkPaneRe = (p: string, q: string, a: string, g: string, o: string, path: string) =>
  new RegExp(
    `^${p}${q}\\(${PANE_CHECK} (?:exit 0|\\(echo ${FB_TOK}${a} exit 0\\))\\) ${a} if exist ${path} \\(call ${path}(?:\\s+([A-Za-z0-9_.-]+))? 2${g}nul ${o} exit /b 0\\)(?: else \\(echo ${FB_TOK}\\))?${q}$`,
    'i'
  )
const ARGV_PRE = "'([^\\s;&|<>\\r\\n\"']+)'\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+"
const SN_PRE = '([^\\s;&|<>\\r\\n"\']+)\\s+\\/d\\/v:off\\/c\\s+'
const PANE_PATTERNS: readonly [WindowsGuardedCmdQuoting, RegExp][] = [
  ['unquoted', mkPaneRe(EXE_PRE, '', '\\^&', '\\^>', '\\^\\|\\^\\|', PATH_TOK)],
  ['quoted', mkPaneRe(EXE_PRE, '"', '&', '>', '\\|\\|', PATH_TOK)],
  ['shell-neutral', mkPaneRe(SN_PRE, '"', '&', '>', '\\|\\|', PATH_TOK)],
  ['argv', mkPaneRe(ARGV_PRE, '', '&', '>', '\\|\\|', ARGV_TOK)],
  ['cmd-inline', mkPaneRe('()', '', '&', '>', '\\|\\|', PATH_TOK)]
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

const isPromptFb = (q: WindowsGuardedCmdQuoting, p: string, fb: string) =>
  (q === 'quoted' || q === 'cmd-inline') &&
  fb === CURSOR_PROMPT_FB &&
  p.toLowerCase().endsWith(CURSOR_PROMPT_SUFFIX)

export type CmdGuardOptions = {
  args?: readonly string[]
  fallbackStdout?: string
  fallbackJsonObject?: boolean
  allowJsonObjectFallback?: boolean
  quoting?: WindowsGuardedCmdQuoting
  env?: NodeJS.ProcessEnv
}

const fmtCmd = (
  exe: string,
  q: Exclude<WindowsGuardedCmdQuoting, 'cmd-inline'>,
  inner: string,
  uInner: string
) =>
  q === 'unquoted'
    ? `${exe} /d /v:off /c ${uInner}`
    : q === 'argv'
      ? `'${exe}' /d /v:off /c ${inner}`
      : q === 'shell-neutral'
        ? `${exe.replaceAll('\\', '/')} /d/v:off/c "${inner}"`
        : `${exe} /d /v:off /c "${inner}"`

const resolveCmdFb = (q: WindowsGuardedCmdQuoting, p: string, o: CmdGuardOptions) => {
  const f = o.fallbackStdout
  if (f === undefined) {
    return o.fallbackJsonObject ? '{}' : undefined
  }
  return f === '{}' || isPromptFb(q, p, f) ? f : o.allowJsonObjectFallback ? '{}' : null
}

/** Wraps a cmd-safe drive-letter `.cmd`/`.exe` path in a pane-and-existence guard. */
export function buildWindowsGuardedCmdHookCommand(
  scriptPath: string,
  options: CmdGuardOptions = {}
): string | null {
  const q = options.quoting ?? 'unquoted'
  const args = options.args ?? []
  const cmdFb = resolveCmdFb(q, scriptPath, options)
  const ok = (q === 'argv' ? SAFE_ARGV_PATH : SAFE_WINDOWS_CMD_FILE_PATH).test(scriptPath)
  if (!ok || args.length > 1 || args.some((a) => !SAFE_CMD_ARG.test(a)) || cmdFb === null) {
    return null
  }
  const els = cmdFb ? ` else (echo ${cmdFb})` : ''
  const argPath = q === 'argv' ? `'${scriptPath}'` : scriptPath
  const target = args.length > 0 ? `${argPath} ${args.join(' ')}` : argPath
  const inner = `${buildCmdInlinePaneGuardPrefix(cmdFb)}if exist ${argPath} (call ${target} 2>nul || exit /b 0)${els}`
  if (q === 'cmd-inline') {
    return inner
  }
  const exe = resolveSafeWindowsCmdExe(options.env)
  const uExit = cmdFb ? `(echo ${cmdFb}^& exit 0)` : 'exit 0'
  const uIn = `(${PANE_CHECK} ${uExit}) ^& if exist ${scriptPath} (call ${target} 2^>nul ^|^| exit /b 0)${els}`
  return exe ? fmtCmd(exe, q, inner, uIn) : null
}

/** Prefixes a PowerShell fallback with an outer `cmd.exe` pane guard so non-pane calls never spawn PowerShell. */
export const buildCmdInlinePaneGuardPrefix = (fb?: string): string =>
  `(${PANE_CHECK} ${fb === '{}' || fb === CURSOR_PROMPT_FB ? `(echo ${fb}& exit 0)` : 'exit 0'}) & `

/** Registers a fail-open Windows batch hook command with encoded PowerShell fallback for unsafe paths. */
export function wrapWindowsGuardedBatchHookCommand(
  scriptPath: string,
  options: CmdGuardOptions & {
    hookEnv?: Record<string, string>
    stdinMayStayOpen?: boolean
    utf8?: boolean
  } = {}
): string {
  const q = options.quoting ?? 'unquoted'
  const cmd = buildWindowsGuardedCmdHookCommand(scriptPath, { ...options, quoting: q })
  if (cmd !== null) {
    return cmd
  }
  const fb = options.fallbackStdout
  const enc = wrapWindowsHookCommand(scriptPath, options.hookEnv ?? {}, {
    args: options.args,
    useProcessPolicyEnvironment:
      /\.exe$/i.test(scriptPath) || isSafeUnicodeWindowsBatchHookPath(scriptPath),
    fallbackStdout: fb,
    stdinMayStayOpen: options.stdinMayStayOpen,
    utf8: options.utf8
  })
  if (q === 'cmd-inline') {
    return `${buildCmdInlinePaneGuardPrefix(fb)}${enc}`
  }
  const exe = resolveSafeWindowsCmdExe(options.env)
  const psPre = exe
    ? `${exe.slice(0, -7).replaceAll('\\', '/').toLowerCase()}windowspowershell/v1.0/powershell.exe `
    : ''
  if (!exe || (fb !== undefined && fb !== '{}') || !enc.toLowerCase().startsWith(psPre)) {
    return enc
  }
  const uIn = `(${PANE_CHECK} ${fb ? `(echo ${fb}^& exit 0)` : 'exit 0'}) ^& ${enc}`
  return fmtCmd(exe, q, `${buildCmdInlinePaneGuardPrefix(fb)}${enc}`, uIn)
}

function matchGuardedCmdScriptPath(command: string, pattern: RegExp): string | null {
  const m = command.match(pattern)
  return m &&
    SAFE_WINDOWS_CMD_EXE_PATH.test(m[1]) &&
    m[2] === m[3] &&
    SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH.test(m[2])
    ? m[2]
    : null
}

function matchPaneCmd(
  cmd: string,
  re: RegExp,
  q: WindowsGuardedCmdQuoting
): ParsedWindowsGuardedCmd | null {
  const m = cmd.match(re)
  if (!m) {
    return null
  }
  const [, exe, paneFb, checkPath, callPath, arg, elseFb] = m
  const exeRe = q === 'shell-neutral' ? SAFE_FWD_CMD_EXE : SAFE_WINDOWS_CMD_EXE_PATH
  const pathRe = q === 'argv' ? SAFE_ORCA_ARGV_PATH : SAFE_ORCA_MANAGED_WINDOWS_CMD_PATH
  const fbOk =
    paneFb === elseFb &&
    (checkPath.toLowerCase().endsWith(CURSOR_PROMPT_SUFFIX)
      ? isPromptFb(q, checkPath, paneFb ?? '')
      : paneFb === undefined || paneFb === '{}')
  return (q === 'cmd-inline' ? exe === '' : exeRe.test(exe)) &&
    fbOk &&
    checkPath === callPath &&
    pathRe.test(checkPath)
    ? { scriptPath: checkPath, args: arg ? [arg] : [], quoting: q, hasPaneGuard: true }
    : null
}

/** Recovers script path, args, and guard form when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommandDetails(
  command: string
): ParsedWindowsGuardedCmd | null {
  const t = command.trim()
  const pane = PANE_PATTERNS.map(([q, re]) => matchPaneCmd(t, re, q)).find(Boolean)
  if (pane) {
    return pane
  }
  const u = matchGuardedCmdScriptPath(t, GUARDED_CMD_PATTERN)
  const q = u ? null : matchGuardedCmdScriptPath(t, LEGACY_QUOTED_GUARDED_CMD_PATTERN)
  const sp = u ?? q
  return sp
    ? { scriptPath: sp, args: [], quoting: u ? 'unquoted' : 'quoted', hasPaneGuard: false }
    : null
}

/** Recovers the guarded script path only when the entire command is Orca's guarded cmd wrapper. */
export function parseWindowsGuardedCmdHookCommand(command: string): string | null {
  return parseWindowsGuardedCmdHookCommandDetails(command)?.scriptPath ?? null
}

const PANE_GUARD_RE = new RegExp(
  `\\$env:ORCA_PANE_KEY\\s+-or\\s+\\$env:${ORCA_SCRUB_SAFE_PANE_ENV}`,
  'i'
)

/**
 * True when an already-matched managed Windows command points into Orca's `.orca/agent-hooks`
 * directory and lacks a non-hanging missing-script guard that agy can launch.
 */
export function shouldRepairOrphanedWindowsHookCommand(command: string): boolean {
  const trimmed = command.trim()
  const parsed = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (parsed !== null) {
    return !(parsed.hasPaneGuard && parsed.quoting === 'unquoted')
  }
  const enc = trimmed.match(ENCODED_POWERSHELL_PAYLOAD)
  if (enc) {
    try {
      const dec = Buffer.from(enc[1], 'base64').toString('utf16le')
      // Legacy encoded launchers drain stdin with ReadToEnd(), which hangs when Antigravity holds stdin open.
      const safe =
        PANE_GUARD_RE.test(dec) &&
        /Test-Path\s+-LiteralPath/i.test(dec) &&
        !/ReadToEnd\s*\(/i.test(dec)
      return !safe && /[\\/]\.orca[\\/]agent-hooks[\\/]/i.test(dec)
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
