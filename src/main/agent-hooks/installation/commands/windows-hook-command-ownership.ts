import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS,
  ORCA_PANE_ENV,
  WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import { parseWindowsGuardedCmdHookCommandDetails } from './windows-guarded-cmd-hook-command'

const escapeLiteral = (literal: string): string => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const POWERSHELL_NEUTRAL_LITERAL = MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS.map(escapeLiteral).join('|')
// Historical fallback replies before #45522 (Cursor) and #44660 (Antigravity PreToolUse) stay owned.
const POWERSHELL_FALLBACK_LITERAL = [
  ...MANAGED_HOOK_NEUTRAL_STDOUT_LITERALS,
  '{"permission":"allow"}',
  '{"decision":"ask"}'
]
  .map(escapeLiteral)
  .join('|')
const POWERSHELL_ENCODED_COMMAND =
  /^(?:if\s+defined\s+ORCA_PANE_KEY\s+)?(?:"(?:[^"\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?'|[A-Za-z]:[\\/][^;&|<>\r\n"']*[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|(?:[^\s;&|<>\r\n"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?)(?:\s+-[A-Za-z]+(?:\s+[A-Za-z]+)?)*\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i
const POWERSHELL_PROGRESS_PREFIX = /^\$ProgressPreference\s*=\s*'SilentlyContinue';\s*/i
const POWERSHELL_PANE_GUARD_PREFIX = new RegExp(
  `^if\\s*\\(\\s*-not\\s*\\(\\s*\\$env:${ORCA_PANE_ENV}(?:\\s+-or\\s+\\$env:${ORCA_SCRUB_SAFE_PANE_ENV})?\\s*\\)\\s*\\)\\s*\\{\\s*(?:Write-Output\\s+'(?:${POWERSHELL_NEUTRAL_LITERAL})';\\s*)?exit\\s+0\\s*\\};\\s*`,
  'i'
)
const POWERSHELL_FALLBACK_WRITE_OUTPUT_PREFIX = new RegExp(
  `^Write-Output\\s+'(?:${POWERSHELL_FALLBACK_LITERAL})';\\s*`,
  'i'
)
const POWERSHELL_POLICY_PREFIX =
  /^(?:try\s*\{\s*Set-ExecutionPolicy\s+-Scope\s+Process\s+-ExecutionPolicy\s+Bypass\s+-Force\s+-ErrorAction\s+SilentlyContinue\s*\}\s*catch\s*\{\s*\};\s*|\$env:PSExecutionPolicyPreference\s*=\s*'Bypass';\s*)/i
const POWERSHELL_UTF8_PREFIX =
  /^\[Console\]::InputEncoding\s*=\s*New-Object\s+System\.Text\.UTF8Encoding;\s*\$OutputEncoding\s*=\s*\[Console\]::InputEncoding;\s*/i
const WINDOWS_CMD_CODEX_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+--%\s+\/d\s+\/v:off\s+\/c\s+@"([^"\r\n]+)"$/i
const WINDOWS_CMD_DIRECT_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+\/d\s+\/c\s+([^\s;&|<>\r\n"']+)(?:\s+([A-Za-z0-9_.-]+))?$/i
const POWERSHELL_ENV_ASSIGNMENT = /^\$env:[A-Za-z_][A-Za-z0-9_]*\s*=\s*'(?:[^']|'')*';\s*/i
const POWERSHELL_TEST_PATH_BRANCH =
  /^if\s*\(\s*Test-Path\s+-LiteralPath\s+'((?:[^']|'')+)'\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*'((?:[^']|'')+)'(?:\s+'([A-Za-z0-9_.-]+)')?;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i
const POWERSHELL_HOME_BRANCH =
  /^(?:\$homePath\s*=\s*\$env:HOME\s+-replace\s+'\^\/\(\[A-Za-z\]\)\/',\s*'\$1:\/';\s*\$scriptPath\s*=\s*Join-Path\s+\$homePath|\$scriptPath\s*=\s*Join-Path\s+\$env:USERPROFILE)\s+'\.orca\\agent-hooks\\([^'\\]+)';\s*if\s*\(\s*Test-Path\s+-LiteralPath\s+\$scriptPath\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*\$scriptPath;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i

export type ManagedPathOwnershipContext = {
  scriptNames: ReadonlySet<string>
  agentName: string
  nativeExeSuffix: RegExp
  isManagedScriptPathValue: (pathValue: string, scriptNames: ReadonlySet<string>) => boolean
}

function isOrcaPowerShellTail(tail: string): boolean {
  let rest = tail.trim()
  if (rest.startsWith(';')) {
    rest = rest.slice(1).trimStart()
  }
  if (!rest) {
    return true
  }
  rest = rest.replace(POWERSHELL_FALLBACK_WRITE_OUTPUT_PREFIX, '')
  if (rest.startsWith(WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD)) {
    rest = rest.slice(WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD.length).trimStart()
    if (rest.startsWith(';')) {
      rest = rest.slice(1).trimStart()
    }
  }
  rest = rest.replace(/^\[Console\]::In\.ReadToEnd\(\)\s*\|\s*Out-Null(?:;\s*)?/i, '')
  rest = rest.replace(/^Write-Output\s+'\{\}';\s*/i, '')
  rest = rest.replace(/^exit\s+0$/i, '')
  return rest.trim().length === 0
}

export function isManagedPowerShellScript(
  script: string,
  ctx: ManagedPathOwnershipContext
): boolean {
  const trimmed = script.trim().replace(POWERSHELL_PANE_GUARD_PREFIX, '')
  const literalMatch = trimmed.match(POWERSHELL_TEST_PATH_BRANCH)
  if (literalMatch) {
    const firstPath = literalMatch[1].replaceAll("''", "'")
    const secondPath = literalMatch[2].replaceAll("''", "'")
    const arg = literalMatch[3]
    if (!isOrcaPowerShellTail(literalMatch[4])) {
      return false
    }
    if (ctx.nativeExeSuffix.test(firstPath.replaceAll('\\', '/'))) {
      return firstPath === secondPath && arg === ctx.agentName
    }
    return (
      ctx.isManagedScriptPathValue(firstPath, ctx.scriptNames) &&
      ctx.isManagedScriptPathValue(secondPath, ctx.scriptNames)
    )
  }

  const homeMatch = trimmed.match(POWERSHELL_HOME_BRANCH)
  return (
    homeMatch !== null && ctx.scriptNames.has(homeMatch[1]) && isOrcaPowerShellTail(homeMatch[2])
  )
}

export function isManagedPowerShellEncodedCommand(
  command: string,
  ctx: ManagedPathOwnershipContext
): boolean {
  const match = command.trim().match(POWERSHELL_ENCODED_COMMAND)
  if (!match) {
    return false
  }
  let decoded: string
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf16le').trim()
  } catch {
    return false
  }
  let rest = decoded
    .replace(POWERSHELL_PROGRESS_PREFIX, '')
    .replace(POWERSHELL_PANE_GUARD_PREFIX, '')
    .replace(POWERSHELL_POLICY_PREFIX, '')
    .replace(POWERSHELL_PANE_GUARD_PREFIX, '')
    .replace(POWERSHELL_UTF8_PREFIX, '')
    .replace(POWERSHELL_PANE_GUARD_PREFIX, '')
  while (POWERSHELL_ENV_ASSIGNMENT.test(rest)) {
    rest = rest.replace(POWERSHELL_ENV_ASSIGNMENT, '')
  }
  return isManagedPowerShellScript(rest, ctx)
}

export function isManagedWindowsCmdCommand(
  command: string,
  ctx: ManagedPathOwnershipContext
): boolean {
  const trimmed = command.trim()
  const guarded = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (guarded !== null) {
    if (ctx.nativeExeSuffix.test(guarded.scriptPath.replaceAll('\\', '/'))) {
      return guarded.args.length === 1 && guarded.args[0] === ctx.agentName
    }
    return (
      ctx.isManagedScriptPathValue(guarded.scriptPath, ctx.scriptNames) && guarded.args.length <= 1
    )
  }
  const codexMatch = trimmed.match(WINDOWS_CMD_CODEX_LAUNCHER)
  if (codexMatch) {
    return ctx.isManagedScriptPathValue(codexMatch[1], ctx.scriptNames)
  }
  const directMatch = trimmed.match(WINDOWS_CMD_DIRECT_LAUNCHER)
  return directMatch !== null && ctx.isManagedScriptPathValue(directMatch[1], ctx.scriptNames)
}
