import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  latestUnresolvedNativeChatUsageLimitCut,
  type NativeChatUsageLimitCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { StructuredAgentSessionHostCapabilityState } from '../../../../../shared/agent-session/capabilities/structured-agent-session-host-capability'
import {
  structuredAgentSessionFollowUpsQueue,
  structuredAgentSessionQueueEnabled
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

/** What decides, per send, whether it asks the host to hold it as a card. */
export type StructuredAgentSessionQueueDelivery = {
  capability: StructuredAgentSessionHostCapabilityState
  /** The follow-up setting reads Queue. */
  followUpsQueue: boolean
  isWorking: boolean
  stopping: boolean
  session: Parameters<typeof structuredAgentSessionQueueEnabled>[1]
  prompts: Parameters<typeof structuredAgentSessionQueueEnabled>[2]
}

/** The alternate flips the setting first; a waiting command and unanswerable prompts still decide after it. */
export function structuredAgentSessionSendQueues(
  queue: StructuredAgentSessionQueueDelivery,
  alternate?: boolean
): boolean {
  const followUpsQueue = structuredAgentSessionFollowUpsQueue(queue.followUpsQueue, {
    alternate,
    isWorking: queue.isWorking,
    stopping: queue.stopping
  })
  return (
    queue.capability === 'supported' &&
    structuredAgentSessionQueueEnabled(followUpsQueue, queue.session, queue.prompts)
  )
}

export function structuredAgentSessionQueueRequest(
  queue: StructuredAgentSessionQueueDelivery,
  send: { alternate?: boolean; waitsItsTurn?: boolean } = {}
): 'queue-if-active' | undefined {
  const queues = send.waitsItsTurn
    ? structuredAgentSessionSendQueues({ ...queue, followUpsQueue: true })
    : structuredAgentSessionSendQueues(queue, send.alternate)
  return queues ? 'queue-if-active' : undefined
}

export function queueUsageLimitApplies(
  strict: NativeChatUsageLimitCut | null,
  unresolved: NativeChatUsageLimitCut | null,
  rows: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  latestTurn: AgentSessionLatestTurn | null | undefined,
  agent: AgentType
): boolean {
  if (strict) {
    return true
  }
  if (!unresolved) {
    return false
  }
  let switching = false
  let hasUnknown = false
  for (const send of submissions) {
    if (send.dispatchState === 'unknown') {
      hasUnknown = true
    }
    if (send.dispatchState !== 'pending') {
      continue
    }
    if (
      !isQueuedAgentJournalSubmission(send) ||
      !send.targetSelection ||
      send.targetSelection.agent === agent
    ) {
      return false
    }
    switching = true
  }
  if (!switching || !hasUnknown) {
    return switching
  }
  // Ignore only switch attempts so each unknown user row counts at its actual position.
  return (
    latestUnresolvedNativeChatUsageLimitCut(
      rows,
      submissions.filter((send) => send.dispatchState !== 'unknown'),
      undefined,
      latestTurn
    ) !== null
  )
}
