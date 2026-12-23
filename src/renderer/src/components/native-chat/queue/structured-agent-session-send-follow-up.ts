import { nativeChatSendFollowUp } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  structuredAgentSessionSendQueues,
  type StructuredAgentSessionQueueDelivery
} from './structured-agent-session-queue-request'

export function structuredAgentSessionSendFollowUp(
  queue: StructuredAgentSessionQueueDelivery,
  support: { interruptSteers?: boolean }
) {
  return {
    ...nativeChatSendFollowUp((alternate) => structuredAgentSessionSendQueues(queue, alternate)),
    ...(support.interruptSteers ? { offersInterrupt: true as const } : {})
  }
}
