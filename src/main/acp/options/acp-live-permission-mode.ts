import {
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  acpSharedLivePermissionModes,
  assertAutoPermissionOffered,
  reconcileAcpHandshakePermissionChild
} from '../launch/acp-launch-permission-modes'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { AcpAgentError } from '../transport/acp-errors'
import type { AcpStructuredTurns } from '../turns/acp-structured-turns'

export type LivePermissionSession = Pick<
  AcpStructuredSession,
  'spec' | 'connection' | 'options' | 'permissionModes' | 'permission' | 'launchArgsGrantFullAccess'
>

export type AcpDeferredPermissionHooks = {
  timeoutMs: number
  turns?: Pick<AcpStructuredTurns, 'running' | 'whenIdle'>
  isLive?: () => boolean
  onApplied?: () => void
  onFailed?: (mode: AgentChatPermissionMode, error: unknown) => void
}

const ACP_HANDSHAKE_MODE_TIMEOUT_MS = 30_000

// Mode writes per running chat, in pick order, so an earlier pick never lands after a later one.
const modeWrites = new WeakMap<LivePermissionSession, Promise<void>>()
// Monotonic pick sequence per session so stale retries cannot overwrite a newer choice.
const pickVersions = new WeakMap<object, number>()
// Latest picked choice per session so in-flight looser writes cannot re-enable auto-approval.
const latestPicks = new WeakMap<object, AgentChatPermissionChoice>()
// Agents with an unanswered mode write: it may still land, so their mode stays unknown until a restart.
const unansweredModes = new WeakSet<object>()
// Kept agents that refused a mode write: their mode changes only by a restart from then on.
const refusedModes = new WeakSet<object>()

export function nextAcpPermissionPickVersion(
  session: LivePermissionSession,
  mode?: AgentChatPermissionChoice
): number {
  const next = (pickVersions.get(session) ?? 0) + 1
  pickVersions.set(session, next)
  if (mode !== undefined) {
    latestPicks.set(session, mode)
    if (mode !== 'full-access' && session.permission === 'full-access') {
      session.permission = mode
    }
  } else {
    latestPicks.delete(session)
  }
  return next
}

export function acpPermissionPickVersion(session: LivePermissionSession): number {
  return pickVersions.get(session) ?? 0
}

/** Whether `error` is a temporary mid-turn busy refusal for this agent's permission-mode write. */
export function isAcpPermissionModeBusy(
  session: Pick<LivePermissionSession, 'spec'>,
  error: unknown
): boolean {
  return error instanceof AcpAgentError && session.spec.dialect.modeChangeBusy?.(error) === true
}

/** Never auto-approve commands when either the user's pick or the agent's enforced mode is not full-access. */
export function syncDeferredAcpCommandPermission(
  session: Pick<LivePermissionSession, 'permission' | 'spec' | 'options' | 'permissionModes'>,
  wanted: AgentChatPermissionMode,
  running: AgentChatPermissionChoice | null = acpRunningPermission(session)
): void {
  if (wanted === 'full-access' && running !== 'full-access') {
    session.permission = running ?? 'ask'
  } else if (wanted !== 'full-access' && session.permission === 'full-access') {
    session.permission = wanted
  }
}

/** Applies the chat's permission mode during session handshake; returns a mode deferred on busy. */
export async function applyAcpHandshakePermissionMode(input: {
  child: Pick<LivePermissionSession, 'spec' | 'permissionModes' | 'permission' | 'options'>
  connection: Pick<LivePermissionSession['connection'], 'kept' | 'setConfigOption' | 'setMode'>
  options: LivePermissionSession['options']
  agentName: string
  reopen: boolean
  wanted: AgentChatPermissionChoice | undefined
  launchVersion?: string
  agentVersion?: string
  assertStarting: () => void
}): Promise<AgentChatPermissionMode | undefined> {
  const { child, connection, options, agentName, reopen, assertStarting } = input
  reconcileAcpHandshakePermissionChild({
    child,
    options,
    launchVersion: input.launchVersion,
    agentVersion: input.agentVersion,
    wanted: input.wanted,
    kept: Boolean(connection.kept),
    agentName
  })
  const mode = child.spec.permissionModeConfig
  // A kept agent runs with the mode it had; a mid-turn change could be refused and end it.
  if (!mode || input.wanted === 'own' || connection.kept) {
    return undefined
  }
  const wanted = input.wanted ?? 'ask'
  const requested = child.permissionModes?.[wanted]
  if (requested === undefined) {
    throw new Error(`${agentName} on this host cannot run in the ${wanted} permission mode`)
  }
  const configId = options.permissionConfigId()
  const usesConfig = options.hasPermissionConfigOption()
  const usesSessionModes = !usesConfig && options.sessionModes.has()
  if (mode.checkAutoOffered && wanted === 'auto' && usesConfig) {
    assertAutoPermissionOffered(options.configOptions, configId, requested, agentName)
  }
  const current = (configOptions: typeof options.configOptions) =>
    configOptions.find((option) => option.id === configId)?.currentValue
  // A reopen already enforcing the mode needs no write, which an agent mid-turn can refuse.
  if (
    reopen &&
    mode.reopenReportsEnforcedMode === true &&
    (usesSessionModes
      ? options.sessionModes.currentModeId() === requested
      : current(options.configOptions) === requested)
  ) {
    return undefined
  }
  try {
    if (usesSessionModes) {
      assertStarting()
      await connection.setMode(requested, undefined, ACP_HANDSHAKE_MODE_TIMEOUT_MS, () => {
        options.adoptCurrentMode(requested)
      })
      assertStarting()
    } else {
      await connection.setConfigOption(configId, requested, undefined, ({ configOptions }) => {
        assertStarting()
        if (current(configOptions) !== requested) {
          throw new Error('Permission mode could not be confirmed')
        }
        options.adoptConfigOptions(configOptions)
      })
    }
  } catch (error) {
    assertStarting()
    if (
      !reopen ||
      mode.reopenReportsEnforcedMode !== true ||
      !isAcpPermissionModeBusy(child, error)
    ) {
      throw error
    }
    const reported = options.reportedPermissionMode(child.permissionModes)
    syncDeferredAcpCommandPermission(
      child,
      wanted,
      isAgentChatPermissionMode(reported) ? reported : null
    )
    return wanted
  }
  assertStarting()
  return undefined
}

/** The choice the agent runs under now: Orca's own for requests it answers, else the agent's
 *  reported session mode; null when that mode is none of Orca's. */
export function acpRunningPermission(
  session: Pick<LivePermissionSession, 'spec' | 'options' | 'permissionModes' | 'permission'>
): AgentChatPermissionChoice | null {
  if (!session.spec.permissionModeConfig) {
    return session.permission
  }
  if (unansweredModes.has(session)) {
    return null
  }
  if (session.permission === 'own') {
    return 'own'
  }
  const reported = session.options.reportedPermissionMode(session.permissionModes)
  return isAgentChatPermissionMode(reported) ? reported : null
}

/** Whether `session` can switch to `mode` live (a write before the send), not by a restart. */
export function acpModeTakesLive(
  session: LivePermissionSession,
  mode: AgentChatPermissionChoice
): boolean {
  const sharedModes = acpSharedLivePermissionModes(session, mode)
  const liveCapable =
    sharedModes !== undefined ||
    session.connection.kept?.agentExited === false ||
    session.spec.permissionModeConfig?.reopenReportsEnforcedMode === true
  if (!liveCapable || mode === 'own' || unansweredModes.has(session) || refusedModes.has(session)) {
    return false
  }
  return session.spec.permissionModeConfig
    ? (sharedModes ?? session.permissionModes)?.[mode] !== undefined
    : !session.launchArgsGrantFullAccess && mode !== 'auto'
}

/** Settles once every mode write queued for this chat, including writes appended while waiting, has settled. */
export async function acpPermissionWritesSettled(session: LivePermissionSession): Promise<void> {
  for (let tail = modeWrites.get(session); tail; tail = modeWrites.get(session)) {
    await tail
    if (modeWrites.get(session) === tail) {
      return
    }
  }
}

/** Serializes a permission-mode write onto the session's ordered write chain. */
export function queueAcpPermissionWrite(
  session: LivePermissionSession,
  task: (
    write: (
      mode: AgentChatPermissionChoice,
      timeoutMs: number,
      expectedVersion?: number
    ) => Promise<void>
  ) => Promise<void>
): Promise<void> {
  const written = (modeWrites.get(session) ?? Promise.resolve()).then(() =>
    task((mode, timeoutMs, expectedVersion) =>
      writeAcpSessionMode(session, mode, timeoutMs, expectedVersion)
    )
  )
  modeWrites.set(
    session,
    written.catch(() => undefined)
  )
  return written
}

function applyConfirmedCommandPermission(
  session: LivePermissionSession,
  confirmed: AgentChatPermissionChoice,
  expectedVersion?: number
): void {
  const superseded =
    expectedVersion !== undefined && acpPermissionPickVersion(session) !== expectedVersion
  const latest = latestPicks.get(session)
  if (
    superseded ||
    (confirmed === 'full-access' && latest !== undefined && latest !== 'full-access')
  ) {
    if (session.permission === 'full-access') {
      session.permission = latest && latest !== 'full-access' ? latest : 'ask'
    }
    return
  }
  session.permission = confirmed
}

async function writeAcpSessionMode(
  session: LivePermissionSession,
  mode: AgentChatPermissionChoice,
  timeoutMs: number,
  expectedVersion?: number
): Promise<void> {
  const modes = acpSharedLivePermissionModes(session, mode) ?? session.permissionModes
  // Own has no session mode to set, and a launch-granted mode has none either.
  const value = mode === 'own' ? undefined : modes?.[mode]
  if (value === undefined) {
    return
  }
  if (mode === 'auto' && session.spec.permissionModeConfig?.checkAutoOffered) {
    assertAutoPermissionOffered(
      session.options.configOptions,
      session.options.permissionConfigId(),
      value,
      session.spec.agent
    )
  }
  session.permissionModes = modes
  if (acpRunningPermission(session) === mode) {
    applyConfirmedCommandPermission(session, mode, expectedVersion)
    return
  }
  const usesConfig = session.options.hasPermissionConfigOption()
  if (!usesConfig && session.options.sessionModes.has()) {
    try {
      await session.connection.setMode(value, undefined, timeoutMs, () => {
        session.options.adoptCurrentMode(value)
      })
    } catch (error: unknown) {
      if (!(error instanceof AcpAgentError)) {
        unansweredModes.add(session)
        if (session.permission === 'full-access') {
          session.permission = 'ask'
        }
      } else if (session.connection.kept && !isAcpPermissionModeBusy(session, error)) {
        refusedModes.add(session)
      }
      throw error
    }
    applyConfirmedCommandPermission(session, mode, expectedVersion)
    return
  }
  const configId = session.options.permissionConfigId()
  // Not the shared option writer: its revision would supersede a send's model or effort write.
  const reply = await session.connection
    .setConfigOption(configId, value, undefined, undefined, timeoutMs)
    .catch((error: unknown) => {
      // Only the agent's refusal proves the mode held; otherwise the next send restarts the agent.
      if (!(error instanceof AcpAgentError)) {
        unansweredModes.add(session)
        if (session.permission === 'full-access') {
          session.permission = 'ask'
        }
      } else if (session.connection.kept && !isAcpPermissionModeBusy(session, error)) {
        refusedModes.add(session)
      }
      throw error
    })
  if (reply.configOptions.find((option) => option.id === configId)?.currentValue !== value) {
    // Do not treat the prior cached mode as proof when the reply omits or disagrees with the mode.
    unansweredModes.add(session)
    if (session.permission === 'full-access') {
      session.permission = 'ask'
    }
    throw new Error('Permission mode could not be confirmed')
  }
  session.options.adoptConfigOptions(reply.configOptions)
  applyConfirmedCommandPermission(session, mode, expectedVersion)
}
