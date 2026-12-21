import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import {
  ORCA_PANE_ENV,
  WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD
} from '../scripts/hook-stdin-contract'
import { parseWindowsGuardedCmdHookCommandDetails } from './windows-guarded-cmd-hook-command'

// Historical fallback replies before #45522 (Cursor) and #44660 (Antigravity PreToolUse) stay owned.
export const HISTORICAL_FALLBACK_STDOUT_LITERALS = [
  '{"permission":"allow"}',
  '{"decision":"ask"}'
] as const

const EMPTY_OBJECT_REPLY_AGENTS = new Set([
  'claude',
  'openclaude',
  'qoder',
  'qoder-cn',
  'qwen-code',
  'codebuddy',
  'gemini',
  'copilot',
  'cursor',
  'antigravity'
])
const EMPTY_OBJECT_REPLY_SCRIPTS = new Set([
  'antigravity-pre-invocation.cmd',
  'antigravity-post-invocation.cmd',
  'antigravity-post-tool-use.cmd'
])

const POWERSHELL_ENCODED_COMMAND =
  /^(?:if\s+defined\s+ORCA_PANE_KEY\s+)?(?:"(?:[^"\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"|'(?:[^'\r\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?'|[A-Za-z]:[\\/][^;&|<>\r\n"']*[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe|(?:[^\s;&|<>\r\n"']*[\\/])?(?:powershell|pwsh)(?:\.exe)?)(?:\s+-[A-Za-z]+(?:\s+[A-Za-z]+)?)*\s+-EncodedCommand\s+([A-Za-z0-9+/=]+)$/i
const POWERSHELL_PROGRESS_PREFIX = /^\$ProgressPreference\s*=\s*'SilentlyContinue';\s*/i
// Match the exact generated alias clause and capture any reply literal for case-sensitive validation.
const POWERSHELL_PANE_GUARD_PREFIX = new RegExp(
  `^if\\s*\\(\\s*-not\\s*\\(\\s*\\$env:${ORCA_PANE_ENV}\\s+-or\\s+\\$env:${ORCA_SCRUB_SAFE_PANE_ENV}\\s*\\)\\s*\\)\\s*\\{\\s*(?:Write-Output\\s+'([^']*)';\\s*)?exit\\s+0\\s*\\};\\s*`,
  'i'
)
const POWERSHELL_WRITE_OUTPUT_PREFIX = /^Write-Output\s+'([^']*)';\s*/i
const POWERSHELL_POLICY_PREFIX =
  /^(?:try\s*\{\s*Set-ExecutionPolicy\s+-Scope\s+Process\s+-ExecutionPolicy\s+Bypass\s+-Force\s+-ErrorAction\s+SilentlyContinue\s*\}\s*catch\s*\{\s*\};\s*|\$env:PSExecutionPolicyPreference\s*=\s*'Bypass';\s*)/i
const POWERSHELL_UTF8_PREFIX =
  /^\[Console\]::InputEncoding\s*=\s*New-Object\s+System\.Text\.UTF8Encoding;\s*\$OutputEncoding\s*=\s*\[Console\]::InputEncoding;\s*/i
const WINDOWS_CMD_CODEX_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+--%\s+\/d\s+\/v:off\s+\/c\s+@"([^"\r\n]+)"$/i
const WINDOWS_CMD_DIRECT_LAUNCHER =
  /^(?:[^\s;&|<>\r\n"']*[\\/])?cmd(?:\.exe)?\s+\/d\s+\/c\s+([^\s;&|<>\r\n"']+)(?:\s+([A-Za-z0-9_.-]+))?$/i
const POWERSHELL_ENV_ASSIGNMENT = /^\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*'((?:[^']|'')*)';\s*/i
const POWERSHELL_TEST_PATH_BRANCH =
  /^if\s*\(\s*Test-Path\s+-LiteralPath\s+'((?:[^']|'')+)'\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*'((?:[^']|'')+)'(?:\s+'([A-Za-z0-9_.-]+)')?;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i
const POWERSHELL_HOME_BRANCH =
  /^(?:\$homePath\s*=\s*\$env:HOME\s+-replace\s+'\^\/\(\[A-Za-z\]\)\/',\s*'\$1:\/';\s*\$scriptPath\s*=\s*Join-Path\s+\$homePath|\$scriptPath\s*=\s*Join-Path\s+\$env:USERPROFILE)\s+'\.orca\\agent-hooks\\([^'\\]+)';\s*if\s*\(\s*Test-Path\s+-LiteralPath\s+\$scriptPath\s+-PathType\s+Leaf\s*\)\s*\{\s*&\s*\$scriptPath;\s*exit\s+\$LASTEXITCODE\s*\}(.*)$/i

export type ManagedPathOwnershipContext = {
  scriptNames: ReadonlySet<string>
  agentName: string
  nativeExeSuffix: RegExp
  isManagedScriptPathValue: (pathValue: string, scriptNames: ReadonlySet<string>) => boolean
  isManagedNativeExePath?: (exePath: string) => boolean
}

function matchesNativeExe(exePath: string, ctx: ManagedPathOwnershipContext): boolean {
  return ctx.isManagedNativeExePath
    ? ctx.isManagedNativeExePath(exePath)
    : ctx.nativeExeSuffix.test(exePath.replaceAll('\\', '/'))
}

/** Case-sensitive check that a neutral/historical reply belongs to this agent and invocation. */
export function isAllowedManagedHookReply(
  reply: string | undefined,
  ctx: ManagedPathOwnershipContext,
  options: {
    allowHistorical?: boolean
    env?: Readonly<Record<string, string>>
    runtimeHome?: boolean
  } = {}
): boolean {
  const cursorResponse = options.env?.ORCA_CURSOR_HOOK_RESPONSE
  const agyEvent = options.env?.ORCA_ANTIGRAVITY_EVENT
  if (reply === undefined) {
    return cursorResponse === undefined
  }
  if (reply === '{}') {
    if (
      (cursorResponse !== undefined && cursorResponse !== '{}') ||
      agyEvent === 'Stop' ||
      agyEvent === 'PreToolUse'
    ) {
      return false
    }
    return (
      EMPTY_OBJECT_REPLY_AGENTS.has(ctx.agentName) ||
      [...ctx.scriptNames].some((name) => EMPTY_OBJECT_REPLY_SCRIPTS.has(name)) ||
      (options.allowHistorical === true && ctx.scriptNames.has('antigravity-stop.cmd'))
    )
  }
  if (options.runtimeHome) {
    return false
  }
  if (reply === '{"continue":true}') {
    return (
      (ctx.agentName === 'cursor' && cursorResponse === '{"continue":true}') ||
      ctx.scriptNames.has('cursor-before-submit-prompt-hook.cmd')
    )
  }
  if (reply === '{"decision":""}') {
    return (
      (ctx.agentName === 'antigravity' && agyEvent === 'Stop') ||
      ctx.scriptNames.has('antigravity-stop.cmd')
    )
  }
  if (!options.allowHistorical) {
    return false
  }
  if (reply === '{"permission":"allow"}') {
    return (
      ctx.agentName === 'cursor' &&
      (cursorResponse === undefined || cursorResponse === '{"permission":"allow"}')
    )
  }
  return (
    reply === '{"decision":"ask"}' &&
    ((ctx.agentName === 'antigravity' && (agyEvent === undefined || agyEvent === 'PreToolUse')) ||
      ctx.scriptNames.has('antigravity-pre-tool-use.cmd'))
  )
}

function stripPowerShellPaneGuard(script: string): {
  rest: string
  hasPaneGuard: boolean
  paneGuardReply: string | undefined
} {
  const match = script.match(POWERSHELL_PANE_GUARD_PREFIX)
  return match
    ? { rest: script.slice(match[0].length), hasPaneGuard: true, paneGuardReply: match[1] }
    : { rest: script, hasPaneGuard: false, paneGuardReply: undefined }
}

function parseOrcaPowerShellTail(tail: string): { valid: boolean; reply: string | undefined } {
  let rest = tail.trim()
  if (rest.startsWith(';')) {
    rest = rest.slice(1).trimStart()
  }
  if (!rest) {
    return { valid: true, reply: undefined }
  }
  let reply: string | undefined
  const leadingWrite = rest.match(POWERSHELL_WRITE_OUTPUT_PREFIX)
  if (leadingWrite) {
    reply = leadingWrite[1]
    rest = rest.slice(leadingWrite[0].length)
  }
  const hasEnvGuard = rest.startsWith(WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD)
  if (hasEnvGuard) {
    rest = rest.slice(WINDOWS_POWERSHELL_HOOK_ENVIRONMENT_GUARD.length).trimStart()
    if (rest.startsWith(';')) {
      rest = rest.slice(1).trimStart()
    }
  }
  const drain = rest.match(/^\[Console\]::In\.ReadToEnd\(\)\s*\|\s*Out-Null(?:;\s*)?/i)
  if (drain) {
    rest = rest.slice(drain[0].length)
    // Only the historical/runtime-home `{}` spelling ever appeared after stdin drain.
    const trailingWrite =
      reply === undefined && !hasEnvGuard ? rest.match(/^Write-Output\s+'\{\}';\s*/i) : null
    if (trailingWrite) {
      reply = '{}'
      rest = rest.slice(trailingWrite[0].length)
    }
  }
  rest = rest.replace(/^exit\s+0$/i, '')
  return { valid: rest.trim().length === 0, reply }
}

type ParsedPowerShellState = {
  hasPaneGuard: boolean
  paneGuardReply: string | undefined
  env: Record<string, string>
}

function matchManagedPowerShellScript(
  script: string,
  ctx: ManagedPathOwnershipContext,
  state: ParsedPowerShellState = { hasPaneGuard: false, paneGuardReply: undefined, env: {} }
): { reply: string | undefined } | null {
  let trimmed = script.trim()
  let { hasPaneGuard, paneGuardReply } = state
  if (!hasPaneGuard) {
    const stripped = stripPowerShellPaneGuard(trimmed)
    trimmed = stripped.rest
    hasPaneGuard = stripped.hasPaneGuard
    paneGuardReply = stripped.paneGuardReply
  }

  const validateTail = (
    rawTail: string,
    runtimeHome: boolean
  ): { reply: string | undefined } | null => {
    const tail = parseOrcaPowerShellTail(rawTail)
    if (!tail.valid) {
      return null
    }
    const allowed = hasPaneGuard
      ? tail.reply === paneGuardReply &&
        isAllowedManagedHookReply(paneGuardReply, ctx, {
          allowHistorical: false,
          env: state.env,
          runtimeHome
        })
      : isAllowedManagedHookReply(tail.reply, ctx, {
          allowHistorical: true,
          env: state.env,
          runtimeHome
        })
    return allowed ? { reply: tail.reply } : null
  }

  const literalMatch = trimmed.match(POWERSHELL_TEST_PATH_BRANCH)
  if (literalMatch) {
    const firstPath = literalMatch[1].replaceAll("''", "'")
    const secondPath = literalMatch[2].replaceAll("''", "'")
    const arg = literalMatch[3]
    const matchedTail = validateTail(literalMatch[4], false)
    if (!matchedTail) {
      return null
    }
    if (matchesNativeExe(firstPath, ctx)) {
      return firstPath === secondPath && arg === ctx.agentName ? matchedTail : null
    }
    return ctx.isManagedScriptPathValue(firstPath, ctx.scriptNames) &&
      ctx.isManagedScriptPathValue(secondPath, ctx.scriptNames)
      ? matchedTail
      : null
  }

  const homeMatch = trimmed.match(POWERSHELL_HOME_BRANCH)
  if (!homeMatch || !ctx.scriptNames.has(homeMatch[1])) {
    return null
  }
  return validateTail(homeMatch[2], true)
}

export function isManagedPowerShellScript(
  script: string,
  ctx: ManagedPathOwnershipContext
): boolean {
  return matchManagedPowerShellScript(script, ctx) !== null
}

export function parseManagedPowerShellEncodedCommand(
  command: string,
  ctx: ManagedPathOwnershipContext
): { reply: string | undefined } | null {
  const match = command.trim().match(POWERSHELL_ENCODED_COMMAND)
  if (!match) {
    return null
  }
  let decoded: string
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf16le').trim()
  } catch {
    return null
  }
  let rest = decoded.replace(POWERSHELL_PROGRESS_PREFIX, '')
  let hasPaneGuard = false
  let paneGuardReply: string | undefined
  const consumePaneGuard = (): void => {
    if (hasPaneGuard) {
      return
    }
    const stripped = stripPowerShellPaneGuard(rest)
    rest = stripped.rest
    hasPaneGuard = stripped.hasPaneGuard
    paneGuardReply = stripped.paneGuardReply
  }
  consumePaneGuard()
  rest = rest.replace(POWERSHELL_POLICY_PREFIX, '')
  consumePaneGuard()
  rest = rest.replace(POWERSHELL_UTF8_PREFIX, '')
  consumePaneGuard()
  const env: Record<string, string> = {}
  for (;;) {
    const envMatch = rest.match(POWERSHELL_ENV_ASSIGNMENT)
    if (!envMatch) {
      break
    }
    env[envMatch[1]] = envMatch[2].replaceAll("''", "'")
    rest = rest.slice(envMatch[0].length)
  }
  return matchManagedPowerShellScript(rest, ctx, { hasPaneGuard, paneGuardReply, env })
}

export function isManagedPowerShellEncodedCommand(
  command: string,
  ctx: ManagedPathOwnershipContext
): boolean {
  return parseManagedPowerShellEncodedCommand(command, ctx) !== null
}

export function isManagedWindowsCmdCommand(
  command: string,
  ctx: ManagedPathOwnershipContext
): boolean {
  const trimmed = command.trim()
  const guarded = parseWindowsGuardedCmdHookCommandDetails(trimmed)
  if (guarded !== null) {
    if (guarded.hasFallback && !isAllowedManagedHookReply('{}', ctx, { allowHistorical: true })) {
      return false
    }
    if (matchesNativeExe(guarded.scriptPath, ctx)) {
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
