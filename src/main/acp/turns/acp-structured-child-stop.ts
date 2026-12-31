import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type {
  AcpKeptSessionLike,
  AcpStructuredConnection
} from '../process/acp-structured-connection'
import type { AcpChildStops, AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpBackgroundTaskStopBridge } from '../launch/acp-instructions'
import { AcpAgentError, AcpRequestTimeoutError } from '../transport/acp-errors'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type {
  AgentChildWorkStopAcknowledgement,
  AgentSessionBackgroundTaskStops
} from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { acpBackgroundTaskStopId } from '../timeline/acp-background-task-child-work'
import { acpSubagentOutcome } from '../timeline/acp-subagents'

type ChildStopResult = {
  cancelled: boolean
  stillRunning?: true
  acknowledged?: AgentChildWorkStopAcknowledgement
}
type SubagentStop = NonNullable<AcpDialect['subagentStop']>
type BackgroundTaskStop = NonNullable<AcpDialect['backgroundTaskStop']>

export const NO_ACP_CHILD_STOPS: AcpChildStops = { subagents: false, backgroundTasks: false }

export function acpChildStopCapabilities(
  session?: AcpStructuredChild
): AgentSessionBackgroundTaskStops | undefined {
  return session?.journalClosed === null
    ? {
        supportsTaskStop:
          isAcpReadySession(session) &&
          (session.childStops?.subagents === true || session.childStops?.backgroundTasks === true),
        supportsStopAll: false
      }
    : undefined
}

type ChildStopConnection = Pick<AcpStructuredConnection, 'requestExtension'> & {
  kept?: Pick<AcpKeptSessionLike, 'agentExited'> | null
}
type ChildStopSession = Pick<
  AcpStructuredSession,
  'fence' | 'spec' | 'childStops' | 'backgroundTaskStop' | 'lane'
> & {
  connection: Pick<
    AcpStructuredConnection,
    'exited' | 'closed' | 'requestExtension' | 'closeSession'
  >
}

async function probeAcpSubagentStop(
  connection: ChildStopConnection,
  dialect: AcpDialect
): Promise<boolean> {
  const control = dialect.subagentStop
  if (!control) {
    return false
  }
  try {
    await connection.requestExtension(control.probe.method, control.probe.params, 2_000)
    return false
  } catch (error) {
    // The handler rejects the missing id before reaching its cancellation backend.
    return error instanceof AcpAgentError && control.recognizesProbeError(error)
  }
}

/** Only an explicit unknown-route response hides Stop. */
async function probeAcpBackgroundTaskStop(
  connection: ChildStopConnection,
  dialect: AcpDialect
): Promise<boolean> {
  const control = dialect.backgroundTaskStop
  if (!control) {
    return false
  }
  try {
    await connection.requestExtension(control.probe.method, control.probe.params, 2_000)
    return true
  } catch (error) {
    return !(error instanceof AcpAgentError && control.lacksRoute(error))
  }
}

export async function probeAcpChildStops(
  connection: ChildStopConnection,
  dialect: AcpDialect,
  initialized: InitializeResponse,
  flowing = false,
  bridgeStop?: AcpBackgroundTaskStopBridge
): Promise<AcpChildStops> {
  // A kept agent is probed once its output flows (the daemon may hold it paused till then), and
  // never once it ended: a write would close the connection its output arrives on.
  if (connection.kept && (!flowing || connection.kept.agentExited)) {
    return { subagents: false, backgroundTasks: false }
  }
  const [subagents, rpcBackgroundTasks] = await Promise.all([
    dialect.childSessionStop?.supported(initialized) === true ||
      probeAcpSubagentStop(connection, dialect),
    probeAcpBackgroundTaskStop(connection, dialect)
  ])
  if (rpcBackgroundTasks) {
    return { subagents, backgroundTasks: true }
  }
  if (bridgeStop && (await bridgeStop.probe().catch(() => false))) {
    return { subagents, backgroundTasks: true, backgroundTaskBridge: true }
  }
  return { subagents, backgroundTasks: false }
}

/** Acknowledging `session/close` provisionally settles a started child; a later report refines it. */
async function closeAcpChildSession(
  session: ChildStopSession,
  id: string
): Promise<ChildStopResult> {
  const { children, subagents } = session.lane.translator
  // Tool-call subagents are not ACP child sessions; sending session/close for their tool call id cannot stop them.
  if (!children.live().includes(id) && subagents.has(id) && !subagents.isEnded(id)) {
    return { cancelled: false }
  }
  // Closing a child that has not started running interrupts nothing, so Stop stays available.
  const run = children.executingRun(id)
  let answered = true
  try {
    await session.connection.closeSession(id)
  } catch (error) {
    if (!(error instanceof AcpAgentError || error instanceof AcpRequestTimeoutError)) {
      throw error
    }
    answered = false
  }
  // An ending the child reported while the request was out also confirms the Stop, even if it reran.
  const ended =
    !children.live().includes(id) || (run !== undefined && children.executingRun(id) !== run)
  if (ended || (answered && run !== undefined)) {
    session.lane.apply(children.acknowledgeStop(id, run))
    return { cancelled: true, acknowledged: { taskId: id } }
  }
  return { cancelled: false, stillRunning: true }
}

/** A user's Stop also ends subagents that outlive the cancelled turn. */
export function closeAcpChildSessions(session: AcpStructuredSession): void {
  if (!session.childStops?.subagents || !session.spec.dialect.childSessionStop) {
    return
  }
  for (const id of session.lane.translator.children.live()) {
    void session.connection.closeSession(id).catch(() => undefined)
  }
}

async function stopAcpSubagent(
  session: ChildStopSession,
  control: SubagentStop,
  id: string
): Promise<ChildStopResult> {
  const request = control.request(session.lane.translator.providerSessionId, id)
  let value: unknown
  try {
    value = await session.connection.requestExtension(request.method, request.params)
  } catch (error) {
    // Grok reports missing subagents normally; a refusal proves no cancellation occurred.
    if (error instanceof AcpAgentError) {
      return { cancelled: false, stillRunning: true }
    }
    throw error
  }
  const result = control.response(value, id)
  if (result.state === 'working') {
    return { cancelled: result.cancelled }
  }
  // Missing is not accepted; a terminal state supplies its own outcome.
  const outcome = result.state === undefined ? undefined : acpSubagentOutcome(result.state)
  return result.cancelled || outcome !== undefined
    ? {
        cancelled: result.cancelled,
        acknowledged: { taskId: id, ...(outcome !== undefined ? { outcome } : {}) }
      }
    : { cancelled: false }
}

async function stopAcpBackgroundTask(
  session: ChildStopSession,
  control: BackgroundTaskStop,
  taskId: string
): Promise<ChildStopResult> {
  if (session.connection.exited || session.connection.closed) {
    throw new Error('ACP session is no longer running')
  }
  const request = control.request(session.lane.translator.providerSessionId, taskId)
  let value: unknown
  try {
    value = await session.connection.requestExtension(request.method, request.params)
  } catch (error) {
    // Grok reports missing tasks normally; a refusal proves nothing was killed.
    if (error instanceof AcpAgentError) {
      return { cancelled: false, stillRunning: true }
    }
    throw error
  }
  const outcome = control.response(value, taskId)
  if (outcome === 'refused') {
    return { cancelled: false, stillRunning: true }
  }
  // Settle missing tasks now; later provider completion replaces this with its actual result.
  if (outcome === 'gone') {
    session.lane.apply(session.lane.translator.reconcileBackgroundTask(taskId))
  }
  return { cancelled: true }
}

async function stopAcpBackgroundTaskViaBridge(
  session: ChildStopSession,
  bridge: AcpBackgroundTaskStopBridge,
  taskId: string,
  childHandleId: string
): Promise<ChildStopResult> {
  if (session.connection.exited || session.connection.closed) {
    throw new Error('ACP session is no longer running')
  }
  const outcome = await bridge.stop({
    sessionId: session.lane.translator.providerSessionId,
    taskId
  })
  if (outcome === 'refused') {
    return { cancelled: false, stillRunning: true }
  }
  if (outcome === 'gone') {
    session.lane.apply(session.lane.translator.reconcileBackgroundTask(taskId))
    return { cancelled: true }
  }
  // A cancellation request is non-terminal; wait for real job settlement before latching idle.
  if (outcome === 'requested') {
    return { cancelled: true }
  }
  const now = Date.now()
  session.lane.apply(
    session.lane.translator.backgroundTasks.translate(
      [{ taskId, state: 'idle', settledAt: now, error: '' }],
      { thread: session.lane.translator.providerSessionId },
      now
    )
  )
  return { cancelled: true, acknowledged: { taskId: childHandleId, outcome: 'cancelled' } }
}

/** Handles come from the host's authoritative stoppable-child records. */
export async function stopAcpChildren(
  session: ChildStopSession,
  fence: number,
  taskIds: readonly string[],
  acknowledge: (acknowledgement: AgentChildWorkStopAcknowledgement) => void = () => {}
): Promise<{ cancelled: boolean; stillRunning?: true }> {
  const childSessions =
    session.childStops?.subagents === true && !!session.spec.dialect.childSessionStop
  const subagentStop = session.childStops?.subagents ? session.spec.dialect.subagentStop : undefined
  const bridgeStop =
    session.childStops?.backgroundTasks && session.childStops.backgroundTaskBridge
      ? session.backgroundTaskStop
      : undefined
  const taskStop =
    session.childStops?.backgroundTasks && !bridgeStop
      ? session.spec.dialect.backgroundTaskStop
      : undefined
  const hasTaskStop = taskStop !== undefined || bridgeStop !== undefined
  const routed = (id: string) =>
    acpBackgroundTaskStopId(id) === undefined
      ? subagentStop !== undefined || childSessions
      : hasTaskStop
  if (
    session.fence !== fence ||
    (!subagentStop && !childSessions && !hasTaskStop) ||
    !taskIds.every(routed)
  ) {
    throw new Error('ACP child cancellation is unavailable')
  }
  let cancelled = false
  let stillRunning = false
  for (const id of taskIds) {
    const taskId = acpBackgroundTaskStopId(id)
    const result: ChildStopResult =
      taskId !== undefined && bridgeStop
        ? await stopAcpBackgroundTaskViaBridge(session, bridgeStop, taskId, id)
        : taskId !== undefined && taskStop
          ? await stopAcpBackgroundTask(session, taskStop, taskId)
          : childSessions
            ? await closeAcpChildSession(session, id)
            : subagentStop
              ? await stopAcpSubagent(session, subagentStop, id)
              : { cancelled: false }
    cancelled ||= result.cancelled
    stillRunning ||= result.stillRunning === true
    if (result.acknowledged) {
      acknowledge(result.acknowledged)
    }
  }
  return { cancelled, ...(stillRunning ? { stillRunning: true as const } : {}) }
}
