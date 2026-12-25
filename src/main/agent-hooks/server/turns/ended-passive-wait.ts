import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { ParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

/** Terminal evidence that the main agent works again although its last hook left it done. */
function startsTurnDuringWait(
  state: HookListenerState,
  { paneKey, payload: row, receivedAt }: EnrichedAgentHookEventPayload,
  payload: ParsedAgentStatusPayload,
  workingSince: number | undefined
): boolean {
  if (
    row.state === 'done' ||
    row.mainAgent?.state !== 'done' ||
    payload.state !== 'working' ||
    payload.agentType !== row.agentType
  ) {
    return false
  }
  // `working` re-sent from before the row is the finished turn's.
  return payload.mainAgent
    ? payload.mainAgent.state === 'working' &&
        workingSince !== undefined &&
        workingSince > receivedAt
    : payload.prompt !== '' &&
        payload.prompt !== row.prompt &&
        payload.prompt !== state.lastPromptByPaneKey.get(paneKey)
}

/** The listener's lead stays done until a hook lands, so remember which finished turn's wait is over. */
export function noteTerminalTurnDuringWait(
  state: HookListenerState,
  row: EnrichedAgentHookEventPayload | undefined,
  payload: ParsedAgentStatusPayload,
  workingSince: number | undefined
): boolean {
  if (!row?.payload.mainAgent || !startsTurnDuringWait(state, row, payload, workingSince)) {
    return false
  }
  state.claudeEndedWaitLeadDoneAtByPaneKey.set(row.paneKey, row.payload.mainAgent.stateStartedAt)
  return true
}

/** The hook row to restate once the program works again: the new turn's prompt hook may land later or never. */
export function rowWithEndedWait(
  state: HookListenerState,
  row: EnrichedAgentHookEventPayload,
  payload: ParsedAgentStatusPayload,
  workingSince: number | undefined
): EnrichedAgentHookEventPayload | undefined {
  if (
    !noteTerminalTurnDuringWait(state, row, payload, workingSince) ||
    row.payload.passiveWaitReason === undefined
  ) {
    return undefined
  }
  const { passiveWaitReason: _ended, ...held } = row.payload
  return { ...row, payload: held }
}

/** Child hooks and answers rebuild a row from the finished turn; keep its ended wait out of them. */
export function withoutEndedWait<T extends AgentHookEventPayload>(
  state: HookListenerState,
  event: T
): T {
  const ended = state.claudeEndedWaitLeadDoneAtByPaneKey
  // A Stop after a lost prompt hook keeps the old done clock, yet its wait is new.
  if (
    (event.hookEventName === 'Stop' || event.hookEventName === 'StopFailure') &&
    !event.toolAgentId
  ) {
    ended.delete(event.paneKey)
  }
  const endedDoneAt = ended.get(event.paneKey)
  if (
    endedDoneAt === undefined ||
    event.payload.passiveWaitReason === undefined ||
    event.payload.mainAgent?.stateStartedAt !== endedDoneAt
  ) {
    return event
  }
  const { passiveWaitReason: _ended, ...payload } = event.payload
  return { ...event, payload }
}
