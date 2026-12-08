import type { OrchestrationDb } from '../../db/orchestration-db'
import { chatAssigneeSessionId } from '../lifecycle/chat-assignee'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import { structuredSessionMailReach } from '../../mailbox/routing/structured-session-mail-address'
import { readStructuredMailAdmitFacts } from '../../mailbox/structured-pointer/structured-mailbox-pointer-host'
import {
  describeMailboxDeliveryHold,
  type ChatMailAdmitFacts,
  type MailboxDeliveryHold,
  type UsageLimitHold
} from '../../mailbox/delivery-hold/mailbox-delivery-hold'
import { formatUsageLimitResetClock } from '../../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { WorkerTurnStopDispatch } from './worker-turn-stop-report'
import type { WorkerWakeUnreachableReason, WorkerWakeabilityCheck } from './worker-wake-delivery'

export type WorkerWakeabilityProbeDeps = {
  readStore?: () => AgentSessionRecordReader | null
  readChatAdmit?: (sessionId: string) => Promise<ChatMailAdmitFacts | null>
  readTerminalHold?: (mailbox: string) => MailboxDeliveryHold | null
}

function usageLimitDetail(limit: UsageLimitHold): string | undefined {
  if (limit.state === 'scheduled') {
    const at = formatUsageLimitResetClock(limit.continueAt ?? limit.resetsAt)
    return `Orca scheduled an automatic continue at ${at}`
  }
  if (limit.state === 'off' && limit.off === 'setting') {
    return 'automatic continue is off in Settings'
  }
  if (limit.state === 'off' && limit.off === 'asleep') {
    return 'its workspace is asleep'
  }
  if (limit.state === 'cancelled') {
    return 'automatic continue was cancelled'
  }
  if (limit.state === 'failed') {
    return 'automatic continue gave up'
  }
  return undefined
}

/** Classifies whether a worker can receive a wake message right now, reusing the canonical chat
 *  reach/admission and terminal hold readers. Returns null when delivery can proceed. */
export function createWorkerWakeabilityCheck(
  deps: WorkerWakeabilityProbeDeps = {}
): WorkerWakeabilityCheck {
  const readStore = deps.readStore ?? readAgentSessionRecordStore
  const readChatAdmit = deps.readChatAdmit ?? readStructuredMailAdmitFacts

  return async (
    db: OrchestrationDb,
    target: WorkerTurnStopDispatch
  ): Promise<WorkerWakeUnreachableReason | null> => {
    if (target.kind === 'remote') {
      return { kind: 'legacy-remote' }
    }
    const { dispatch } = target
    const sessionId =
      dispatch.assignee_orca_session_id ?? chatAssigneeSessionId(dispatch.assignee_handle)
    if (sessionId) {
      const store = readStore()
      if (!store) {
        return null
      }
      const record = store.getRecord(sessionId)
      if (!record) {
        return store.isSessionUnreadable?.(sessionId) ? null : { kind: 'closed-chat' }
      }
      const reach = structuredSessionMailReach(store, record, db)
      if (reach.kind === 'ended') {
        return reach.reason === 'closed'
          ? { kind: 'closed-chat' }
          : { kind: 'detached', detail: 'its worker identity is no longer live' }
      }
      if (reach.kind !== 'reachable') {
        return null
      }
      const facts = await readChatAdmit(reach.session.sessionId)
      if (!facts) {
        return null
      }
      if (!facts.attached || !facts.fenced) {
        return { kind: 'detached', detail: 'its chat is not attached to its agent' }
      }
      if (facts.failedTurn?.usageLimit) {
        return { kind: 'usage-limit', detail: usageLimitDetail(facts.failedTurn.usageLimit) }
      }
      if (facts.failedTurn) {
        return { kind: 'held', detail: 'its last turn failed' }
      }
      if (facts.refusal) {
        return { kind: 'held', detail: facts.refusal }
      }
      if (facts.turnBlocksMail) {
        return { kind: 'adopted-turn' }
      }
      return null
    }
    const mailbox = `dispatch:${dispatch.id}`
    const hold = deps.readTerminalHold?.(mailbox) ?? null
    if (!hold) {
      return null
    }
    if (hold.kind === 'asleep' && (hold.waking || hold.resuming)) {
      return null
    }
    if (hold.kind === 'detached') {
      return { kind: 'detached' }
    }
    return { kind: 'held', detail: describeMailboxDeliveryHold(mailbox, hold) }
  }
}
