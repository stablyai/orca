import { cloudConversation } from '../../shared/connectors/connector-cloud-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotRunDeliveryDependencies } from './bot-run-results'

/** Null too for a thread Orca Cloud can't name, such as a Feishu chat's. */
export function runtimeReplyInThread(
  runtime: OrcaRuntimeService
): BotRunDeliveryDependencies['replyInThread'] {
  return (key, replyId, text, turnFor) => {
    const conversation = cloudConversation(key)
    return conversation
      ? (runtime
          .getConnectorCloud()
          ?.reply({ replyId, conversation, turnId: Date.now(), text, turnFor }) ?? null)
      : null
  }
}
