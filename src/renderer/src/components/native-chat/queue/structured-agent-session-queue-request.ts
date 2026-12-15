import { nativeChatSendFollowUp } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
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
  alternate?: boolean
): 'queue-if-active' | undefined {
  return structuredAgentSessionSendQueues(queue, alternate) ? 'queue-if-active' : undefined
}

/**
 * Whether a send steers the turn the host is running, so it carries no agent pick. Reads the host's
 * own running state: between queued turns the chat looks busy, but the next send still switches.
 */
export function structuredAgentSessionSendSteers(hostWorking: boolean, queues: boolean): boolean {
  return hostWorking && !queues
}

export function structuredAgentSessionRequestedDelivery(
  queue: StructuredAgentSessionQueueDelivery,
  isWorking: boolean,
  requested?: 'immediate' | 'queue-if-active',
  alternate?: boolean
): 'immediate' | 'queue-if-active' | undefined {
  return requested ?? structuredAgentSessionQueueRequest({ ...queue, isWorking }, alternate)
}

export function structuredAgentSessionQueueControls(
  queue: StructuredAgentSessionQueueDelivery,
  steerCapability: StructuredAgentSessionHostCapabilityState
) {
  return {
    sendsQueue: structuredAgentSessionSendQueues(queue),
    queue,
    steerCapability,
    sendFollowUp: nativeChatSendFollowUp((alternate) =>
      structuredAgentSessionSendQueues(queue, alternate)
    )
  }
}
