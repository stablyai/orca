import { isAllowedManagedHookReply, type ManagedHookEnvPair } from './managed-hook-reply'
import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { quotePowerShellLiteral } from '../../../../shared/shell/launch/powershell-native-argument'
import { getSystem32ExePath } from '../../../windows/windows-command-paths'
import { WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD } from '../scripts/hook-stdin-contract'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './windows-native-hook-executable'

// Absolute forward-slash paths prevent PATH hijacking and survive cmd.exe and Git Bash.
export function getWindowsSystem32Path(relativePath: string): string {
  return getSystem32ExePath(relativePath).replaceAll('\\', '/')
}

export function getWindowsPowerShellExecutablePath(): string {
  return getWindowsSystem32Path('WindowsPowerShell/v1.0/powershell.exe')
}

/** AV blocks WindowStyle Hidden with EncodedCommand (#16003); omit it and use direct launchers where possible. */
export const WINDOWS_POWERSHELL_HOOK_SWITCHES = '-NoProfile'

// Suppress progress before Set-ExecutionPolicy autoloads modules or CLIXML can corrupt merged JSON output.
const HOOK_PROGRESS_SILENCER = "$ProgressPreference='SilentlyContinue'; "

/** Process-scope bypass preserves .ps1 hooks; swallow GPO failures to keep stderr clear for JSON consumers. */
const HOOK_EXECUTION_POLICY_BYPASS =
  'try { Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force -ErrorAction SilentlyContinue } catch {}; '

export type WindowsPowerShellHookOptions = {
  useProcessPolicyEnvironment?: boolean
  /** Exit 0 before execution-policy setup when neither pane variable is defined (null = silent). */
  paneGuardFallback?: string | null
}

/** Exits 0 with the event's neutral stdout before policy, path lookup, or stdin reads outside Orca. */
export function buildWindowsPowerShellPaneGuard(fallbackStdout?: string): string {
  const fallback =
    fallbackStdout === undefined ? '' : `Write-Output ${quotePowerShellLiteral(fallbackStdout)}; `
  return `if (-not ($env:ORCA_PANE_KEY -or $env:${ORCA_SCRUB_SAFE_PANE_ENV})) { ${fallback}exit 0 }; `
}

// Encoding prevents cmd.exe and MSYS from rewriting paths and switches.
export function encodeWindowsPowerShellHookCommand(
  command: string,
  options: WindowsPowerShellHookOptions = {}
): string {
  const paneGuard =
    options.paneGuardFallback === undefined
      ? ''
      : buildWindowsPowerShellPaneGuard(options.paneGuardFallback ?? undefined)
  // Process scope uses this variable; Group Policy still takes precedence.
  const policy = options.useProcessPolicyEnvironment
    ? "$env:PSExecutionPolicyPreference='Bypass'; "
    : HOOK_EXECUTION_POLICY_BYPASS
  return Buffer.from(
    `${HOOK_PROGRESS_SILENCER}${paneGuard}${policy}${command}`,
    'utf16le'
  ).toString('base64')
}

export function wrapWindowsPowerShellEncodedCommand(
  command: string,
  options: WindowsPowerShellHookOptions = {}
): string {
  const exe = getWindowsPowerShellExecutablePath()
  const launcher = /\s/.test(exe) ? `"${exe}"` : exe
  return `${launcher} ${WINDOWS_POWERSHELL_HOOK_SWITCHES} -EncodedCommand ${encodeWindowsPowerShellHookCommand(command, options)}`
}

const STRICT_ORCA_SCRIPT_PATH =
  /^(?:[A-Za-z]:\/+|\/+)(?:[^/\r\n]+\/+)*\.orca\/agent-hooks\/([^/]+)$/i
const CMD_PANE = 'if\\s+not\\s+defined\\s+ORCA_PANE_KEY\\s+if\\s+not\\s+defined\\s+ORCA_AGENT_PANE'
const mkW = (e: string, q: string, a: string, f: string, t: string) =>
  new RegExp(
    `^${e}${q}\\(${CMD_PANE}\\s+(?:exit\\s+0|\\(echo\\s+${f}${a}\\s+exit\\s+0\\))\\)\\s+${a}[ \\t]+${t}${q}$`,
    'i'
  )
const BC =
  '([A-Za-z]:\\\\(?:[A-Za-z0-9_.~-]+\\\\)*System32\\\\cmd\\.exe)\\s+\\/d\\s+\\/v:off\\s+\\/c\\s+'
const FC = '([A-Za-z]:\\/(?:[A-Za-z0-9_.~-]+\\/)*System32\\/cmd\\.exe)\\s+\\/d\\/v:off\\/c\\s+'
const CMD_WRAPS = [
  mkW('()', '', '&', '(\\{\\}|\\{"continue":true\\})', '(\\S[^\\r\\n]*)'),
  mkW(FC, '"', '&', '(\\{\\})', '([^"\\s][^"\\r\\n]*)'),
  mkW(BC, '"', '&', '(\\{\\})', '([^"\\s][^"\\r\\n]*)'),
  mkW(`'${BC.replace(')\\s+', ")'\\s+")}`, '', '&', '(\\{\\})', '(\\S[^\\r\\n]*)'),
  mkW(BC, '', '\\^&', '(\\{\\})', '(\\S[^\\r\\n]*)')
] as const
const LEGACY_KIRO_PS_PREFIX = /^if\s+defined\s+ORCA_PANE_KEY\s+/i
const CANONICAL_POWERSHELL_EXE =
  /^(?:powershell\.exe|"[A-Za-z]:[\\/](?:[^"\r\n]*[\\/])?System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe"|[A-Za-z]:[\\/](?:[^;&|<>\r\n"']*[\\/])?System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|"\$\{SYSTEMROOT-\}\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe")$/i
const POWERSHELL_ENCODED_COMMAND =
  /^("(?:[^"\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?'|[A-Za-z]:[\\/](?:[^;&|<>\r\n"']*[\\/])?System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|(?:[^\s;&|<>\r\n"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?)((?:\s+-[A-Za-z]+(?:\s+[A-Za-z]+)?)*)\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i
const POWERSHELL_PANE_GUARD_PREFIX =
  /^if\s*\(\s*-not\s*\(\s*\$env:ORCA_PANE_KEY\s*-or\s*\$env:ORCA_AGENT_PANE\s*\)\s*\)\s*\{\s*(?:Write-Output\s+'((?:[^']|'')*)';\s*)?exit\s+0\s*\};\s*/i
const POWERSHELL_STRIP_PREFIXES = [
  /^\$ProgressPreference\s*=\s*'SilentlyContinue';\s*/i,
  /^(?:try\s*\{\s*Set-ExecutionPolicy\s+-Scope\s+Process\s+-ExecutionPolicy\s+Bypass\s+-Force\s+-ErrorAction\s+SilentlyContinue\s*\}\s*catch\s*\{\s*\};\s*|\$env:PSExecutionPolicyPreference\s*=\s*'Bypass';\s*)/i,
  /^\[Console\]::InputEncoding\s*=\s*New-Object\s+System\.Text\.UTF8Encoding;\s*\$OutputEncoding\s*=\s*\[Console\]::InputEncoding;\s*/i
] as const
const POWERSHELL_ENV_ASSIGNMENT =
  /^\$env:(ORCA_COPILOT_HOOK_EVENT|ORCA_CURSOR_HOOK_RESPONSE|ORCA_ANTIGRAVITY_EVENT)\s*=\s*'((?:[^']|'')*)';\s*/i
const POWERSHELL_TEST_PATH_BRANCH =
  /^if\s*\(\s*Test-Path\s+-LiteralPath\s+'((?:[^']|'')+)'\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*'((?:[^']|'')+)'(?:\s+'([A-Za-z0-9_.-]+)')?;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i
const POWERSHELL_HOME_BRANCH =
  /^(?:\$homePath\s*=\s*\$env:HOME\s+-replace\s+'\^\/\(\[A-Za-z\]\)\/',\s*'\$1:\/';\s*\$scriptPath\s*=\s*Join-Path\s+\$homePath|\$scriptPath\s*=\s*Join-Path\s+\$env:USERPROFILE)\s+'\.orca\\agent-hooks\\([^'\\]+)';\s*if\s*\(\s*Test-Path\s+-LiteralPath\s+\$scriptPath\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*\$scriptPath;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i

export type PowerShellOwnershipDeps = {
  isAllowedEnv: (key: string, value: string, options?: { runtimeHome?: boolean }) => boolean
  scriptNames: ReadonlySet<string>
  agentName: string
  nativeExeSuffix: RegExp
  isManagedScriptPathValue: (pathValue: string, scriptNames: ReadonlySet<string>) => boolean
  isAllowedBatchArg: (agentName: string, arg: string | undefined) => boolean
}

const isAgy = (a: string) => a === 'antigravity' || a.startsWith('antigravity-')
const isAllowedOut = (o: string | null | undefined, a: string): boolean =>
  o == null ||
  o === '{}' ||
  (o === '{"continue":true}' && a === 'cursor') ||
  (o === '{"decision":""}' && isAgy(a))
const isAllowedHookEnv = (n: string, v: string, d: PowerShellOwnershipDeps, g: boolean) =>
  n === 'ORCA_CURSOR_HOOK_RESPONSE'
    ? d.agentName === 'cursor' && (v === '{}' || v === '{"continue":true}')
    : n === 'ORCA_COPILOT_HOOK_EVENT'
      ? d.agentName === 'copilot' && d.isAllowedBatchArg('copilot', v)
      : !g && d.isAllowedEnv(n, v)
type ReplyState = string | null | undefined | false
const unq = (s: string) => s.replaceAll("''", "'")
const uq = (s: string | undefined) => (s === undefined ? null : unq(s))
const mergeReply = (cur: ReplyState, next: string | null, a: string): ReplyState =>
  cur !== false && isAllowedOut(next, a) && (cur === undefined || cur === next) ? next : false

function isOrcaPowerShellTail(
  tail: string,
  deps: PowerShellOwnershipDeps,
  expected: ReplyState,
  env: ManagedHookEnvPair | null,
  runtimeHome: boolean,
  guarded: boolean
): boolean {
  let r = tail.trim().replace(/^;\s*/, '')
  const out = r.match(/^Write-Output\s+'((?:[^']|'')*)';\s*/i)
  const tr = out ? unq(out[1]) : null
  if (expected === false) {
    return false
  }
  const g = WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
  r = out ? r.slice(out[0].length) : r
  const hasGuard = r.startsWith(g)
  r = (hasGuard ? r.slice(g.length).trimStart().replace(/^;\s*/, '') : r).replace(
    /^\[Console\]::In\.ReadToEnd\(\)\s*\|\s*Out-Null(?:;\s*)?/i,
    ''
  )
  const fb = !out && !hasGuard ? r.match(/^Write-Output\s+'\{\}';\s*/i) : null
  const finalTr = fb ? '{}' : tr
  r = fb ? r.slice(fb[0].length) : r
  return (
    (expected === undefined || finalTr === expected) &&
    isAllowedManagedHookReply(finalTr ?? undefined, deps, {
      allowHistorical: !guarded,
      env,
      runtimeHome
    }) &&
    r.replace(/^exit\s+0$/i, '').trim() === ''
  )
}

export function isManagedPowerShellScript(
  script: string,
  deps: PowerShellOwnershipDeps,
  requireStrictRoot = false,
  expectedReply?: ReplyState,
  env: ManagedHookEnvPair | null = null,
  expectedArg?: string
): boolean {
  const { agentName: a, scriptNames: s } = deps
  const raw = script.trim()
  const pane = raw.match(POWERSHELL_PANE_GUARD_PREFIX)
  const reply = pane ? mergeReply(expectedReply, uq(pane[1]), a) : expectedReply
  const rest = pane ? raw.slice(pane[0].length) : raw
  const lit = reply === false ? null : rest.match(POWERSHELL_TEST_PATH_BRANCH)
  if (lit) {
    const p1 = unq(lit[1])
    const norm = p1.replaceAll('\\', '/')
    const sm = norm.match(STRICT_ORCA_SCRIPT_PATH)
    const strict = pane !== null || requireStrictRoot
    const argOk =
      deps.isAllowedBatchArg(a, lit[3]) && (!expectedArg || !lit[3] || lit[3] === expectedArg)
    const ok = deps.nativeExeSuffix.test(norm)
      ? strict && lit[3] === a && sm?.[1].toLowerCase() === WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME
      : (strict ? sm !== null && s.has(sm[1]) : deps.isManagedScriptPathValue(p1, s)) && argOk
    return p1 === unq(lit[2]) && ok && isOrcaPowerShellTail(lit[4], deps, reply, env, false, strict)
  }
  const home = reply === false ? null : rest.match(POWERSHELL_HOME_BRANCH)
  return (
    home !== null &&
    s.has(home[1]) &&
    isOrcaPowerShellTail(home[2], deps, reply, env, true, pane !== null || requireStrictRoot)
  )
}

const ROOT_TAIL = /\/System32\/(?:cmd|WindowsPowerShell\/v1\.0\/powershell)\.exe$/i
const rootOf = (p: string) => p.replaceAll('\\', '/').replace(ROOT_TAIL, '').toLowerCase()

export function isManagedPowerShellEncodedCommand(
  command: string,
  deps: PowerShellOwnershipDeps,
  expectedReply?: string | null
): boolean {
  const raw = command.trim()
  const cur = deps.agentName === 'cursor'
  const wrap = CMD_WRAPS.map((re) => raw.match(re)).find(Boolean) ?? null
  let reply: ReplyState = !wrap
    ? expectedReply
    : wrap[1] && cur
      ? false
      : mergeReply(expectedReply, wrap[2] ?? null, deps.agentName)
  let guarded = wrap !== null
  const body = wrap ? wrap[3] : raw.replace(LEGACY_KIRO_PS_PREFIX, '')
  const m = reply === false ? null : body.match(POWERSHELL_ENCODED_COMMAND)
  if (!m || (wrap?.[1] && rootOf(wrap[1]) !== rootOf(m[1]))) {
    return false
  }
  let rest = Buffer.from(m[3], 'base64').toString('utf16le').trim()
  let hasPane = false
  for (const pre of POWERSHELL_STRIP_PREFIXES) {
    rest = rest.replace(pre, '')
    const pane = rest.match(POWERSHELL_PANE_GUARD_PREFIX)
    if (pane) {
      reply = mergeReply(reply, uq(pane[1]), deps.agentName)
      hasPane = guarded = true
      rest = rest.slice(pane[0].length)
    }
  }
  const badExe =
    guarded && (!CANONICAL_POWERSHELL_EXE.test(m[1]) || m[2].trim().toLowerCase() !== '-noprofile')
  if (reply === false || (wrap && !hasPane) || (cur && (wrap !== null) !== hasPane) || badExe) {
    return false
  }
  let env: ManagedHookEnvPair | null = null
  let copEv: string | undefined
  const em = rest.match(POWERSHELL_ENV_ASSIGNMENT)
  if (em) {
    const key = em[1].toUpperCase()
    const val = unq(em[2])
    if (expectedReply !== undefined || !isAllowedHookEnv(em[1], val, deps, guarded)) {
      return false
    }
    env = [em[1], val]
    if (key === 'ORCA_CURSOR_HOOK_RESPONSE') {
      reply = mergeReply(reply, val, deps.agentName)
    } else if (key === 'ORCA_COPILOT_HOOK_EVENT') {
      copEv = val
    }
    rest = rest.slice(em[0].length)
  }
  return (
    !POWERSHELL_PANE_GUARD_PREFIX.test(rest.trim()) &&
    (!guarded || !cur || env !== null) &&
    isManagedPowerShellScript(rest, deps, guarded, reply, env, copEv)
  )
}
