// Wires the live streaming card store and the reply outbox drainer for one Lark bridge.
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { readImTurnView } from '../im-stream/im-stream-turn-view'
import type { LarkBridgeDeps } from './lark-bridge'
import { answerLarkPrompt } from './lark-prompt-delivery'
import { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkPendingPrompt } from './lark-router'
import { bindStatusCardDrainerCallbacks, type LarkTurnUi } from './lark-status-cards'
import { LarkStream } from './lark-stream'

export function createLarkBridgeRuntime(
  deps: LarkBridgeDeps,
  turnUi: LarkTurnUi,
  replyInThreadDisabled: Set<string>,
  clearAckReactions: (appId: string, messageIds: readonly string[]) => Promise<void>
): { stream: LarkStream; drainer: LarkReplyDrainer } {
  const stream = new LarkStream({
    stateStore: deps.stateStore,
    getClient: deps.getClient,
    getBotNameForApp: deps.getBotNameForApp,
    ...(deps.journal ? { journal: deps.journal } : {}),
    ...(deps.onStreamingChanged ? { onStreamingChanged: deps.onStreamingChanged } : {}),
    ...(deps.now ? { now: deps.now } : {})
  })
  const drainer = new LarkReplyDrainer({
    ...deps,
    replyInThreadDisabled,
    ...bindStatusCardDrainerCallbacks(turnUi, deps.stateStore),
    clearAckReactions,
    finishStream: (appId, deliveryIds) => stream.finish(appId, deliveryIds),
    readProcess: async (sessionId, messageId) => {
      try {
        const reads = await deps.journal?.()?.journalReads(sessionId)
        return reads ? await readImTurnView(reads, messageId) : null
      } catch {
        return null
      }
    },
    retryBaseMs: deps.outboxRetryBaseMs
  })
  return { stream, drainer }
}

/** Follows the chat this Lark conversation is linked to, so its reply card can stream. */
export function followLarkStream(
  seam: ExternalConversationSeam | null,
  stream: LarkStream,
  appId: string,
  externalId: string
): void {
  const linked = seam?.linkedChat?.({ source: 'lark', externalId })
  if (linked) {
    stream.watch(linked.sessionId, appId)
  }
}

/** Answers a pending Lark prompt through the bridge's seam and host. */
export function answerLarkBridgePrompt(
  deps: LarkBridgeDeps,
  prompt: LarkPendingPrompt,
  optionId: string,
  actorOpenId: string
): Promise<boolean> {
  return answerLarkPrompt({
    seam: deps.seam(),
    host: deps.host(),
    client: deps.getClient(prompt.appId),
    router: deps.getRouter(),
    resolveActorName: deps.resolveActorName,
    prompt,
    optionId,
    actorOpenId
  })
}

