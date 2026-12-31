import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationSeamDeps } from './external-conversation-host'

type Given = Pick<ExternalConversationSeamDeps, 'store'> & Partial<ExternalConversationSeamDeps>

/** A seam's host where nothing else runs: no hooks, chats, bots, cloud, mirror or reply outbox. */
export function quietSeamDeps(given: Given): ExternalConversationSeamDeps {
  return {
    receipts: new DeliveryReceipts(() => {
      throw new Error('This test keeps no delivery receipts.')
    }),
    onWorkspaceRemoved: () => () => {},
    readHookRow: () => null,
    onAgentPaneChange: () => () => {},
    onLinked: () => {},
    onUnlinked: () => {},
    chatHost: () => null,
    namePlace: async () => null,
    askerImages: async () => [],
    actsForOf: () => undefined,
    freesGoneChats: () => false,
    promptsAudience: () => false,
    replyFill: () => null,
    enqueueLocalTurnReply: () => false,
    unwatchedChatHost: { current: () => null, ensure: async () => null, onChanged: () => () => {} },
    replyAdmitted: () => {},
    slackMirror: () => null,
    repliesFilled: () => {},
    flush: async () => {},
    watched: () => {},
    onTurnEndSettled: () => {},
    ...given
  }
}
