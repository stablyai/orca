import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpChildStops, AcpDialect } from '../acp-dialects/acp-dialect'
import { AcpAgentError, AcpRequestTimeoutError } from '../transport/acp-errors'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type {
  AgentChildWorkStopAcknowledgement,
  AgentSessionBackgroundTaskStops
} from '../../../shared/agent-status/child-work/agent-child-work-stop-targets'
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
        supportsStopAll: false,
        // The timeline settles a listed task locally; the provider need not route a stop.
        supportsDismiss: isAcpReadySession(session)
      }
    : undefined
}

async function probeAcpSubagentStop(
  connection: AcpStructuredConnection,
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
  connection: AcpStructuredConnection,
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
  connection: AcpStructuredConnection,
  dialect: AcpDialect,
  initialized: InitializeResponse,
  flowing = false
): Promise<AcpChildStops> {
  // A kept agent is probed once its output flows (the daemon may hold it paused till then), and
  // never once it ended: a write would close the connection its output arrives on.
  if (connection.kept && (!flowing || connection.kept.agentExited)) {
    return { subagents: false, backgroundTasks: false }
  }
  const [subagents, backgroundTasks] = await Promise.all([
    dialect.childSessionStop?.supported(initialized) === true ||
      probeAcpSubagentStop(connection, dialect),
    probeAcpBackgroundTaskStop(connection, dialect)
  ])
  return { subagents, backgroundTasks }
}

/** The reply only says the request arrived; the child's own report settles it. */
async function closeAcpChildSession(
  session: AcpStructuredSession,
  id: string
): Promise<ChildStopResult> {
  const { children } = session.lane.translator
  // Closing a child that has not started running interrupts nothing, so Stop stays available.
  const started = children.started(id)
  let answered = true
  try {
    await session.connection.closeSession(id)
  } catch (error) {
    if (!(error instanceof AcpAgentError || error instanceof AcpRequestTimeoutError)) {
      throw error
    }
    answered = false
  }
  // An ending the child reported while the request was out also confirms the Stop.
  return (answered && started) || !children.live().includes(id)
    ? { cancelled: true }
    : { cancelled: false, stillRunning: true }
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
  session: AcpStructuredSession,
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
  session: AcpStructuredSession,
  control: BackgroundTaskStop,
  taskId: string,
  now: () => number
): Promise<ChildStopResult> {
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
    session.lane.apply(session.lane.translator.reconcileBackgroundTask(taskId, now()))
  }
  return { cancelled: true }
}

/** Settle listed shells on Orca's side only: OpenCode v2 never reports a background shell's exit
 *  (anomalyco/opencode#67647), so a stale row is cleared by the person who sees it. Anything not
 *  running, or a session from another fence, is left to its own report. */
function dismissAcpBackgroundTasks(
  session: AcpStructuredChild | undefined,
  input: { fence: number; taskIds: readonly string[]; at: number }
): boolean {
  if (!isAcpReadySession(session) || session.fence !== input.fence) {
    return false
  }
  const { translator } = session.lane
  let dismissed = false
  for (const id of input.taskIds) {
    // The renderer names a task by its published child-work handle, as Stop does.
    const taskId = acpBackgroundTaskStopId(id)
    if (taskId === undefined || !translator.backgroundTasks.isRunning(taskId)) {
      continue
    }
    session.lane.apply(translator.reconcileBackgroundTask(taskId, input.at))
    dismissed = true
  }
  return dismissed
}

/** Handles come from the host's authoritative stoppable-child records. */
export async function stopAcpChildren(
  session: AcpStructuredSession,
  input: {
    fence: number
    taskIds: readonly string[]
    acknowledge?: (acknowledgement: AgentChildWorkStopAcknowledgement) => void
    dismiss?: boolean
  },
  now: () => number = Date.now
): Promise<{ cancelled: boolean; stillRunning?: true }> {
  const { fence, taskIds, acknowledge = () => {}, dismiss = false } = input
  if (dismiss) {
    return { cancelled: dismissAcpBackgroundTasks(session, { fence, taskIds, at: now() }) }
  }
  const childSessions =
    session.childStops?.subagents === true && !!session.spec.dialect.childSessionStop
  const subagentStop = session.childStops?.subagents ? session.spec.dialect.subagentStop : undefined
  const taskStop = session.childStops?.backgroundTasks
    ? session.spec.dialect.backgroundTaskStop
    : undefined
  const routed = (id: string) =>
    acpBackgroundTaskStopId(id) === undefined
      ? subagentStop !== undefined || childSessions
      : taskStop !== undefined
  if (
    session.fence !== fence ||
    (!subagentStop && !childSessions && !taskStop) ||
    !taskIds.every(routed)
  ) {
    throw new Error('ACP child cancellation is unavailable')
  }
  let cancelled = false
  let stillRunning = false
  for (const id of taskIds) {
    const taskId = acpBackgroundTaskStopId(id)
    const result: ChildStopResult =
      taskId !== undefined && taskStop
        ? await stopAcpBackgroundTask(session, taskStop, taskId, now)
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
