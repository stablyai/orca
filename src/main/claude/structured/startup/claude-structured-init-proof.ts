import type { ClaudeRemoteControlDefault } from '../remote-control/claude-remote-control-start'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import { CLAUDE_DEFAULT_SETTING_SOURCES } from '../launch/claude-discovery-options'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeAuthDiagnostic } from '../lifecycle/claude-structured-session-event'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  AgentSessionStartFailure,
  type AgentSessionStartReplayKey
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { providerStartupFailureFact } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'

export type ClaudeInitObservation = {
  providerSessionId: string
  uuid: string | null
  /** Only `system/init` reports the running model. */
  model: string | null
  message: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readClaudeFrameString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function readClaudeInit(message: Record<string, unknown>): ClaudeInitObservation | null {
  const hookName = readClaudeFrameString(message, 'hook_name')
  const isInit = message.type === 'system' && message.subtype === 'init'
  const isSessionStart =
    message.type === 'system' &&
    (message.subtype === 'hook_started' || message.subtype === 'hook_response') &&
    hookName?.startsWith('SessionStart:') === true
  if (!isInit && !isSessionStart) {
    return null
  }
  const providerSessionId = readClaudeFrameString(message, 'session_id')
  return providerSessionId
    ? {
        providerSessionId,
        uuid: isInit ? readClaudeFrameString(message, 'uuid') : null,
        model: isInit ? readClaudeFrameString(message, 'model') : null,
        message
      }
    : null
}

/** Whether a frame naming another session refuses startup; foreign frames that do not are ignored.
 *  `system/init` names the running session. Older CLIs (2.1.117) run a resume's SessionStart
 *  hooks before switching from a boot id to the resumed session and stamp their frames with the
 *  boot id, so on a resume those frames prove nothing either way; the first turn's init still
 *  checks it. */
export function claudeForeignFrameRefusesStartup(
  message: Record<string, unknown>,
  launch: { resumesTranscript: boolean }
): boolean {
  if (message.type === 'system' && message.subtype === 'init') {
    return true
  }
  if (launch.resumesTranscript && message.hook_name === 'SessionStart:resume') {
    return false
  }
  return readClaudeInit(message) !== null
}

/** Init and status frames describe the running mode; absent fields preserve the last report. */
export function readClaudeReportedPermissionMode(
  message: Record<string, unknown>
): string | null | undefined {
  if (
    message.type !== 'system' ||
    (message.subtype !== 'init' && message.subtype !== 'status') ||
    message.permissionMode === undefined
  ) {
    return undefined
  }
  return readClaudePermissionMode(message.permissionMode)
}

/** Claude's wire name for a permission mode, in Orca's names; null for one Orca doesn't know. */
export function readClaudePermissionMode(mode: unknown): string | null {
  switch (mode) {
    case 'default':
      return 'ask'
    case 'acceptEdits':
      return 'accept-edits'
    case 'auto':
      return 'auto'
    case 'plan':
      return 'plan'
    case 'bypassPermissions':
      return 'full-access'
    case null:
    default:
      return null
  }
}

export function observeClaudeReportedPermissionMode(
  reports: ClaudeSession['reportedOptions'],
  message: Record<string, unknown>
): boolean {
  const mode = readClaudeReportedPermissionMode(message)
  if (mode === undefined || mode === reports.reportedPermissionMode) {
    return false
  }
  reports.reportedPermissionMode = mode
  return true
}

/** Initialize answers before Orca's first message can switch the mode; older CLIs omit it. */
export function readClaudeOpenedPermissionMode(initialization: unknown): string | null {
  return isRecord(initialization)
    ? readClaudeFrameString(initialization, 'current_permission_mode')
    : null
}

export function readClaudeModels(initialization: unknown): unknown[] {
  return isRecord(initialization) && Array.isArray(initialization.models)
    ? initialization.models
    : []
}

/** The CLI leaves Remote Control auto-connect to SDK hosts; it reports its resolved setting at
 * initialize, and whether only an organization or rollout default turned it on. */
export function readClaudeRemoteControlDefault(
  initialization: unknown
): ClaudeRemoteControlDefault {
  return {
    enabled: isRecord(initialization) && initialization.remote_control_auto_enable === true,
    byDefault: isRecord(initialization) && initialization.remote_control_auto_on_by_default === true
  }
}

/** Empty reports do not retract capabilities: SessionStart and older initialize replies omit them. */
export function readClaudeCapabilities(
  observed: readonly string[],
  ...reports: unknown[]
): readonly string[] {
  for (const report of reports) {
    const advertised = isRecord(report) ? report.capabilities : undefined
    const capabilities = Array.isArray(advertised)
      ? advertised.filter((value): value is string => typeof value === 'string')
      : []
    if (capabilities.length > 0) {
      return capabilities
    }
  }
  return observed
}

export function claudeInitializationAuthError(
  initialization: unknown,
  accountKind?: AgentSessionAccountKind
): AgentSessionAcquisitionRefusal | null {
  const account =
    isRecord(initialization) && isRecord(initialization.account) ? initialization.account : {}
  // An API key (ANTHROPIC_API_KEY or a Console /login key) reports tokenSource "none".
  const apiKeySource = readClaudeFrameString(account, 'apiKeySource')
  return readClaudeFrameString(account, 'tokenSource') === 'none' &&
    (apiKeySource === null || apiKeySource === 'none')
    ? new AgentSessionAcquisitionRefusal(
        'Claude is not signed in for the selected account. Sign in with the Claude CLI for this CLAUDE_CONFIG_DIR, then retry.',
        'notSignedIn',
        accountKind
      )
    : null
}

/** Claude sends ANTHROPIC_CUSTOM_HEADERS' Authorization or X-Api-Key line without a login. */
export function claudeCustomHeadersCarryCredential(headers: unknown): boolean {
  return (
    typeof headers === 'string' &&
    /^[ \t]*(?:authorization|x-api-key)[ \t]*:[ \t]*\S/im.test(headers)
  )
}

/** Whether Claude sends a credential header without a login; its settings env outranks the
 *  launch env's verdict, taken once at launch so the session keeps no credential. */
export function claudeSendsCustomAuthHeader(
  settings: unknown,
  launchSendsCustomAuthHeader: boolean
): boolean {
  const effective = isRecord(settings) && isRecord(settings.effective) ? settings.effective : {}
  const settingsHeaders = isRecord(effective.env)
    ? effective.env.ANTHROPIC_CUSTOM_HEADERS
    : undefined
  return settingsHeaders === undefined || settingsHeaders === null
    ? launchSendsCustomAuthHeader
    : claudeCustomHeadersCarryCredential(settingsHeaders)
}

/** The allowance a send's start spends replaying Claude's no-login answer. A closed name: logs
 *  carry it, never the account, its folder or a credential. */
export const CLAUDE_NO_LOGIN_REPLAY = 'claude-no-login' satisfies AgentSessionStartReplayKey

/** A freshly launched CLI whose keychain read timed out on a loaded host answers
 *  `tokenSource: "none"` for an account that is signed in, so a send's start runs once more before
 *  it says so. The verdict words itself as the refusal does, so every start that does not run
 *  again (one with no send behind it, a spent allowance, a passed ceiling, another account or an
 *  unproven exit) still ends with "isn't signed in" and Sign in. The refusal stays out of the
 *  cause chain, where it would make the verdict final. */
export function claudeNoLoginStartFailure(
  refusal: AgentSessionAcquisitionRefusal
): AgentSessionStartFailure {
  return new AgentSessionStartFailure(
    new Error(refusal.message),
    'safe',
    providerStartupFailureFact(refusal),
    CLAUDE_NO_LOGIN_REPLAY
  )
}

/** Whether a start failed only on Claude's no-login answer, which a send may still replay. */
export function isClaudeNoLoginStartFailure(error: unknown): error is AgentSessionStartFailure {
  return error instanceof AgentSessionStartFailure && error.replayOnce === CLAUDE_NO_LOGIN_REPLAY
}

export function claudeAuthDiagnostic(
  initialization: unknown,
  init: ClaudeInitObservation | null,
  settings: unknown
): ClaudeAuthDiagnostic {
  const env = isRecord(settings) && isRecord(settings.env) ? settings.env : {}
  const account =
    isRecord(initialization) && isRecord(initialization.account) ? initialization.account : {}
  const apiKeySource =
    readClaudeFrameString(account, 'apiKeySource') ??
    (init ? readClaudeFrameString(init.message, 'apiKeySource') : null)
  const configured = (key: string): boolean =>
    (typeof env[key] === 'string' && (env[key] as string).trim().length > 0) ||
    Boolean(process.env[key]?.trim())
  return {
    apiKeySourceConfigured: apiKeySource !== null && apiKeySource !== 'none',
    baseUrlConfigured: configured('ANTHROPIC_BASE_URL'),
    authTokenConfigured: configured('ANTHROPIC_AUTH_TOKEN'),
    apiKeyConfigured: configured('ANTHROPIC_API_KEY'),
    settingSources: CLAUDE_DEFAULT_SETTING_SOURCES
  }
}

/** Startup uses any session proof already observed; it cannot wait for the first turn's init. */
export type ClaudeInitProof = {
  promise: Promise<ClaudeInitObservation>
  resolve: (init: ClaudeInitObservation) => void
  reject: (error: Error) => void
  refuse: () => void
  /** The proof seen so far, or null; throws when it was refused or the child failed first. */
  seen: () => ClaudeInitObservation | null
  /** Refusals after startup must end the published session. */
  onRefusal: ((error: Error) => void) | null
  /** The first refusal recorded, or null. */
  refusal: () => Error | null
}

export function createClaudeInitProof(): ClaudeInitProof {
  let resolvePromise = (_init: ClaudeInitObservation): void => {}
  let rejectPromise = (_error: Error): void => {}
  const promise = new Promise<ClaudeInitObservation>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  void promise.catch(() => {})
  let outcome: { init: ClaudeInitObservation } | { error: Error } | null = null
  let refused: Error | null = null
  const reject = (error: Error): void => {
    outcome ??= { error }
    rejectPromise(error)
  }
  const proof: ClaudeInitProof = {
    promise,
    resolve: (init) => {
      outcome ??= { init }
      resolvePromise(init)
    },
    reject,
    refuse: () => {
      if (outcome && 'init' in outcome) {
        return
      }
      const error = new Error('claude provider session expected')
      refused ??= error
      reject(error)
      proof.onRefusal?.(error)
    },
    seen: () => {
      if (outcome && 'error' in outcome) {
        throw outcome.error
      }
      return outcome?.init ?? null
    },
    onRefusal: null,
    refusal: () => refused
  }
  return proof
}
