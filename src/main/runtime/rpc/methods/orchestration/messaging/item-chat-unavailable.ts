import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export function itemChatUnavailable(): OrchestrationError {
  return new OrchestrationError(
    'item_chat_unavailable',
    "The item's owning chat cannot take mail. No message was sent.",
    { messageSent: false }
  )
}
