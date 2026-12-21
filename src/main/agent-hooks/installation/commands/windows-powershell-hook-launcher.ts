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
const STRICT_ORCA_NATIVE_EXE = new RegExp(
  `^(?:[A-Za-z]:\\/+|\\/+)(?:[^/\\r\\n]+\\/+)*\\.orca\\/agent-hooks\\/${WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME.replaceAll('.', '\\.')}$`,
  'i'
)
const CMD_INLINE_PS_PREFIX =
  /^\(if\s+not\s+defined\s+ORCA_PANE_KEY\s+if\s+not\s+defined\s+ORCA_AGENT_PANE\s+(?:exit\s+0|\(echo\s+(\{\}|\{"continue":true\})&\s+exit\s+0\))\)\s+&\s+/i
const LEGACY_KIRO_PS_PREFIX = /^if\s+defined\s+ORCA_PANE_KEY\s+/i
const CANONICAL_POWERSHELL_EXE =
  /^(?:powershell\.exe|"[A-Za-z]:[\\/][^"\r\n]*[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe"|[A-Za-z]:[\\/][^;&|<>\r\n"']*[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|"\$\{SYSTEMROOT-\}\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe")$/i
const POWERSHELL_ENCODED_COMMAND =
  /^("(?:[^"\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?'|[A-Za-z]:[\\/][^;&|<>\r\n"']*[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|(?:[^\s;&|<>\r\n"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?)((?:\s+-[A-Za-z]+(?:\s+[A-Za-z]+)?)*)\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i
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
  scriptNames: ReadonlySet<string>
  agentName: string
  nativeExeSuffix: RegExp
  isManagedScriptPathValue: (pathValue: string, scriptNames: ReadonlySet<string>) => boolean
  isAllowedBatchArg: (agentName: string, arg: string | undefined) => boolean
}

const isAllowedPaneGuardOutput = (out: string | undefined, agent: string): boolean =>
  out === undefined ||
  out === '{}' ||
  (out === '{"continue":true}' && agent === 'cursor') ||
  (out === '{"decision":""}' && (agent === 'antigravity' || agent.startsWith('antigravity-')))

const isAllowedHookEnvAssignment = (name: string, val: string, deps: PowerShellOwnershipDeps) =>
  name === 'ORCA_CURSOR_HOOK_RESPONSE'
    ? deps.agentName === 'cursor' && (val === '{}' || val === '{"continue":true}')
    : name === 'ORCA_COPILOT_HOOK_EVENT'
      ? deps.agentName === 'copilot' && deps.isAllowedBatchArg('copilot', val)
      : (deps.agentName === 'antigravity' || deps.agentName.startsWith('antigravity-')) &&
        /^[A-Za-z_]+$/.test(val)

function isOrcaPowerShellTail(tail: string, agentName: string): boolean {
  let rest = tail.trim().replace(/^;\s*/, '')
  const out = rest.match(/^Write-Output\s+'((?:[^']|'')*)';\s*/i)
  if (out) {
    if (!isAllowedPaneGuardOutput(out[1].replaceAll("''", "'"), agentName)) {
      return false
    }
    rest = rest.slice(out[0].length)
  }
  const guard = WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
  if (rest.startsWith(guard)) {
    rest = rest.slice(guard.length).trimStart().replace(/^;\s*/, '')
  }
  return (
    rest
      .replace(/^\[Console\]::In\.ReadToEnd\(\)\s*\|\s*Out-Null(?:;\s*)?/i, '')
      .replace(/^Write-Output\s+'\{\}';\s*/i, '')
      .replace(/^exit\s+0$/i, '')
      .trim().length === 0
  )
}

export function isManagedPowerShellScript(
  script: string,
  deps: PowerShellOwnershipDeps,
  requireStrictRoot = false
): boolean {
  const raw = script.trim()
  const pane = raw.match(POWERSHELL_PANE_GUARD_PREFIX)
  if (pane && !isAllowedPaneGuardOutput(pane[1], deps.agentName)) {
    return false
  }
  const rest = pane ? raw.slice(pane[0].length) : raw
  const lit = rest.match(POWERSHELL_TEST_PATH_BRANCH)
  if (lit) {
    const p1 = lit[1].replaceAll("''", "'")
    const arg = lit[3]
    if (p1 !== lit[2].replaceAll("''", "'") || !isOrcaPowerShellTail(lit[4], deps.agentName)) {
      return false
    }
    const norm = p1.replaceAll('\\', '/')
    if (deps.nativeExeSuffix.test(norm)) {
      return arg === deps.agentName && STRICT_ORCA_NATIVE_EXE.test(norm)
    }
    const sm = norm.match(STRICT_ORCA_SCRIPT_PATH)
    const ok =
      pane !== null || requireStrictRoot
        ? sm !== null && deps.scriptNames.has(sm[1])
        : deps.isManagedScriptPathValue(p1, deps.scriptNames)
    return ok && deps.isAllowedBatchArg(deps.agentName, arg)
  }
  const home = rest.match(POWERSHELL_HOME_BRANCH)
  return (
    home !== null && deps.scriptNames.has(home[1]) && isOrcaPowerShellTail(home[2], deps.agentName)
  )
}

export function isManagedPowerShellEncodedCommand(
  command: string,
  deps: PowerShellOwnershipDeps
): boolean {
  let trimmed = command.trim()
  const inline = trimmed.match(CMD_INLINE_PS_PREFIX)
  if (inline && !isAllowedPaneGuardOutput(inline[1], deps.agentName)) {
    return false
  }
  let guarded = inline !== null
  trimmed = inline ? trimmed.slice(inline[0].length) : trimmed.replace(LEGACY_KIRO_PS_PREFIX, '')
  const match = trimmed.match(POWERSHELL_ENCODED_COMMAND)
  if (!match) {
    return false
  }
  let rest: string
  try {
    rest = Buffer.from(match[3], 'base64').toString('utf16le').trim()
  } catch {
    return false
  }
  for (const prefix of POWERSHELL_STRIP_PREFIXES) {
    rest = rest.replace(prefix, '')
    const pane = rest.match(POWERSHELL_PANE_GUARD_PREFIX)
    if (pane) {
      if (!isAllowedPaneGuardOutput(pane[1], deps.agentName)) {
        return false
      }
      guarded = true
      rest = rest.slice(pane[0].length)
    }
  }
  if (
    guarded &&
    (!CANONICAL_POWERSHELL_EXE.test(match[1]) || match[2].trim().toLowerCase() !== '-noprofile')
  ) {
    return false
  }
  for (
    let m = rest.match(POWERSHELL_ENV_ASSIGNMENT);
    m;
    m = rest.match(POWERSHELL_ENV_ASSIGNMENT)
  ) {
    if (!isAllowedHookEnvAssignment(m[1], m[2].replaceAll("''", "'"), deps)) {
      return false
    }
    rest = rest.slice(m[0].length)
  }
  return isManagedPowerShellScript(rest, deps, guarded)
}
