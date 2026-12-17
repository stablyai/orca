import { connectorReplyWords } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { weComReplyAccount } from '../../shared/connector-bot-wecom-contract'
import {
  watchChatNews,
  type ConversationChatHost,
  type EndedChatTurn
} from '../external-conversations/external-conversation-chat'
import type { WeComRoutedMessage } from './wecom-router'
import type { WeComScheduledDelivery } from './wecom-scheduled-delivery'
import type { LiveBot } from './wecom-status'
import { jobId } from './wecom-reminders'

export function sameRegistration(a: LiveBot['credential'], b: LiveBot['credential']): boolean {
  return (
    a === b ||
    Boolean(
      a.installationId &&
      a.installationId === b.installationId &&
      a.botId === b.botId &&
      a.wecomBotId === b.wecomBotId &&
      a.ownerWecomUserId === b.ownerWecomUserId
    )
  )
}

type Origin = { externalId: string; sender: string; msgid: string; node: LiveBot; at: number }
export function followupText(
  turn: EndedChatTurn,
  externalId: string,
  deliveryId: string,
  account: string
): string | null {
  const body = turn.originOpener?.body
  const stamp = body?.kind === 'message' ? body.connectorDelivery : undefined
  if (
    !stamp ||
    stamp.account !== account ||
    stamp.conversation.source !== 'wecom' ||
    stamp.conversation.externalId !== externalId ||
    stamp.deliveryId !== deliveryId ||
    stamp.carried?.length ||
    turn.turnHasLocalSteer ||
    turn.originAttributionSuppressed ||
    turn.turnAnsweredOthers ||
    turn.typedByAnother ||
    turn.steered ||
    turn.stamps?.length ||
    turn.failure
  ) {
    return null
  }
  return connectorReplyWords(turn.turnBotProse ?? '', { bot: true })
}

export class WeComFollowups {
  private readonly origins = new Map<string, Origin>()
  private readonly stopWatching?: () => void
  constructor(
    chats: ConversationChatHost | undefined,
    private readonly session: (node: LiveBot, externalId: string) => string | undefined,
    queue: WeComScheduledDelivery
  ) {
    if (!chats) {
      return
    }
    this.stopWatching = watchChatNews(
      chats,
      (event) => {
        const key = event.sessionId
        const origin = this.origins.get(key)
        if (!origin) {
          return
        }
        if (event.kind === 'closed' || Date.now() - origin.at > 1800000) {
          this.origins.delete(key)
          return
        }
        if (event.kind !== 'turn-ended' || event.outcome !== 'success') {
          return
        }
        void event
          .readTurn()
          .then(async (turn) => {
            const { externalId, msgid, node, sender } = origin
            if (
              !turn.turnItemId ||
              this.origins.get(key) !== origin ||
              session(node, externalId) !== key
            ) {
              return
            }
            const text = followupText(
              turn,
              externalId,
              msgid,
              weComReplyAccount(node.credential.wecomBotId)
            )
            if (!text || Buffer.byteLength(text) > 65536) {
              return
            }
            await queue.enqueue(node, {
              id: jobId(externalId, turn.turnItemId),
              sender,
              externalId,
              text,
              due: Date.now(),
              sessionId: key,
              acknowledged: 0
            })
          })
          .catch(() => console.warn('[wecom] could not queue background reply'))
      },
      'wecom-followups',
      false
    )
  }
  track(message: WeComRoutedMessage, node: LiveBot): void {
    const { externalId, msgid, senderUserId: sender } = message
    const key = this.session(node, externalId)
    if (!key) {
      return
    }
    this.origins.delete(key)
    if (this.origins.size >= 500) {
      const oldest = this.origins.keys().next().value
      if (oldest) {
        this.origins.delete(oldest)
      }
    }
    this.origins.set(key, { externalId, msgid, sender, node, at: Date.now() })
  }
  clear(id: string): void {
    for (const [key, value] of this.origins) {
      if (value.node.credential.wecomBotId === id) {
        this.origins.delete(key)
      }
    }
  }
  stop(): void {
    this.stopWatching?.()
    this.origins.clear()
  }
}
