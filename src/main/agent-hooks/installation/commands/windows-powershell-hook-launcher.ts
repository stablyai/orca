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
  isAllowedEnv: (
    key: string,
    value: string,
    options?: { runtimeHome?: boolean; allowHistorical?: boolean }
  ) => boolean
  scriptNames: ReadonlySet<string>
  agentName: string
  nativeExeSuffix: RegExp
  isManagedScriptPathValue: (pathValue: string, scriptNames: ReadonlySet<string>) => boolean
  isAllowedBatchArg: (agentName: string, arg: string | undefined) => boolean
}

const isAgy = (a: string) => a === 'antigravity' || a.startsWith('antigravity-')
const isAllowedPaneGuardOutput = (out: string | null | undefined, a: string): boolean =>
  out == null ||
  out === '{}' ||
  (out === '{"continue":true}' && a === 'cursor') ||
  (out === '{"decision":""}' && isAgy(a))
const isAllowedHookEnvAssignment = (
  name: string,
  val: string,
  deps: PowerShellOwnershipDeps,
  guarded: boolean
) =>
  name === 'ORCA_CURSOR_HOOK_RESPONSE'
    ? deps.agentName === 'cursor' && (val === '{}' || val === '{"continue":true}')
    : name === 'ORCA_COPILOT_HOOK_EVENT'
      ? deps.agentName === 'copilot' && deps.isAllowedBatchArg('copilot', val)
      : !guarded && deps.isAllowedEnv(name, val)

type ReplyState = string | null | undefined | false
const mergeReply = (cur: ReplyState, next: string | null, a: string): ReplyState =>
  cur !== false && isAllowedPaneGuardOutput(next, a) && (cur === undefined || cur === next)
    ? next
    : false

function isOrcaPowerShellTail(
  tail: string,
  deps: PowerShellOwnershipDeps,
  expected: ReplyState,
  env: ManagedHookEnvPair | null,
  runtimeHome: boolean,
  guarded: boolean
): boolean {
  let rest = tail.trim().replace(/^;\s*/, '')
  const out = rest.match(/^Write-Output\s+'((?:[^']|'')*)';\s*/i)
  let tailReply: string | null = out ? out[1].replaceAll("''", "'") : null
  if (expected === false) {
    return false
  }
  const g = WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
  rest = out ? rest.slice(out[0].length) : rest
  const hasGuard = rest.startsWith(g)
  rest = (hasGuard ? rest.slice(g.length).trimStart().replace(/^;\s*/, '') : rest).replace(
    /^\[Console\]::In\.ReadToEnd\(\)\s*\|\s*Out-Null(?:;\s*)?/i,
    ''
  )
  const fb =
    !out && !hasGuard && (runtimeHome || !guarded)
      ? rest.match(/^Write-Output\s+'\{\}';\s*/i)
      : null
  if (fb) {
    tailReply = '{}'
    rest = rest.slice(fb[0].length)
  }
  return (
    (expected === undefined || tailReply === expected) &&
    isAllowedManagedHookReply(tailReply ?? undefined, deps, {
      allowHistorical: !guarded,
      env,
      runtimeHome
    }) &&
    rest.replace(/^exit\s+0$/i, '').trim() === ''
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
  const raw = script.trim()
  const pane = raw.match(POWERSHELL_PANE_GUARD_PREFIX)
  const reply = pane
    ? mergeReply(expectedReply, pane[1]?.replaceAll("''", "'") ?? null, deps.agentName)
    : expectedReply
  if (reply === false) {
    return false
  }
  const rest = pane ? raw.slice(pane[0].length) : raw
  const strict = pane !== null || requireStrictRoot
  const lit = rest.match(POWERSHELL_TEST_PATH_BRANCH)
  if (lit) {
    const p1 = lit[1].replaceAll("''", "'")
    const arg = lit[3]
    const norm = p1.replaceAll('\\', '/')
    if (
      p1 !== lit[2].replaceAll("''", "'") ||
      !isOrcaPowerShellTail(lit[4], deps, reply, env, false, strict)
    ) {
      return false
    }
    const sm = norm.match(STRICT_ORCA_SCRIPT_PATH)
    if (deps.nativeExeSuffix.test(norm)) {
      return (
        strict &&
        arg === deps.agentName &&
        sm?.[1].toLowerCase() === WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME
      )
    }
    const ok = strict
      ? sm !== null && deps.scriptNames.has(sm[1])
      : deps.isManagedScriptPathValue(p1, deps.scriptNames)
    return (
      ok &&
      deps.isAllowedBatchArg(deps.agentName, arg) &&
      (!expectedArg || !arg || arg === expectedArg)
    )
  }
  const home = rest.match(POWERSHELL_HOME_BRANCH)
  return (
    home !== null &&
    deps.scriptNames.has(home[1]) &&
    isOrcaPowerShellTail(home[2], deps, reply, env, true, strict)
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
  const match = reply === false ? null : body.match(POWERSHELL_ENCODED_COMMAND)
  if (!match || (wrap?.[1] && rootOf(wrap[1]) !== rootOf(match[1]))) {
    return false
  }
  let rest = Buffer.from(match[3], 'base64').toString('utf16le').trim()
  let hasInnerPane = false
  for (const prefix of POWERSHELL_STRIP_PREFIXES) {
    rest = rest.replace(prefix, '')
    const pane = rest.match(POWERSHELL_PANE_GUARD_PREFIX)
    if (pane) {
      reply = mergeReply(reply, pane[1]?.replaceAll("''", "'") ?? null, deps.agentName)
      hasInnerPane = guarded = true
      rest = rest.slice(pane[0].length)
    }
  }
  const badExe =
    guarded &&
    (!CANONICAL_POWERSHELL_EXE.test(match[1]) || match[2].trim().toLowerCase() !== '-noprofile')
  if (
    reply === false ||
    (wrap && !hasInnerPane) ||
    (cur && (wrap !== null) !== hasInnerPane) ||
    badExe
  ) {
    return false
  }
  let env: ManagedHookEnvPair | null = null
  let copEv: string | undefined
  const m = rest.match(POWERSHELL_ENV_ASSIGNMENT)
  if (m) {
    const key = m[1].toUpperCase()
    const val = m[2].replaceAll("''", "'")
    if (expectedReply !== undefined || !isAllowedHookEnvAssignment(m[1], val, deps, guarded)) {
      return false
    }
    env = [m[1], val]
    if (key === 'ORCA_CURSOR_HOOK_RESPONSE') {
      reply = mergeReply(reply, val, deps.agentName)
    } else if (key === 'ORCA_COPILOT_HOOK_EVENT') {
      copEv = val
    }
    rest = rest.slice(m[0].length)
  }
  return (
    !POWERSHELL_PANE_GUARD_PREFIX.test(rest.trim()) &&
    (!guarded || !cur || env !== null) &&
    isManagedPowerShellScript(rest, deps, guarded, reply, env, copEv)
  )
}
