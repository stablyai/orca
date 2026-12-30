import { BoundedMap } from '#shared/collections/bounded-map'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'
import { acpToolImagePaths } from './acp-tool-images'
import {
  ACP_ANONYMOUS_TEXT_STREAM,
  acpNamedTextKey,
  type AcpTurnMessages
} from './acp-turn-messages'

const MAX_ROW_IMAGES = 20

/** Pictures an agent puts in its reply. They end the words before them, so words after them start a
 *  row below; pictures with nothing between them share one row. */
export class AcpMessageImages {
  private readonly parts = new BoundedMap<string, number>({ maxEntries: 256 })
  private readonly rows = new BoundedMap<string, number>({ maxEntries: 256 })
  private open: { turn: string; key: string; paths: string[] } | undefined

  constructor(private readonly messages: AcpTurnMessages) {}

  /** The notification, its text renamed when the agent goes on with a message a picture split. */
  afterPicture(notification: SessionNotification | undefined): SessionNotification | undefined {
    const update = notification?.update
    if (
      !notification ||
      this.parts.size === 0 ||
      update?.sessionUpdate !== 'agent_message_chunk' ||
      update.content.type !== 'text' ||
      !update.messageId
    ) {
      return notification
    }
    const part = this.parts.get(update.messageId)
    return part === undefined
      ? notification
      : {
          ...notification,
          update: { ...update, messageId: `${update.messageId}#after-picture-${part}` }
        }
  }

  /** The row events for a picture in the reply; null leaves the update to its own reader. */
  events(
    turn: string | undefined,
    update: SessionUpdate,
    running: string | undefined,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] | null {
    const picture =
      update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'image'
    if (!picture) {
      if (update.sessionUpdate !== 'usage_update') {
        this.open = undefined
      }
      return null
    }
    const [path] =
      turn === undefined ? [] : acpToolImagePaths([{ type: 'content', content: update.content }])
    if (turn === undefined || !path) {
      return null
    }
    const events: ProviderTimelineEvent[] = []
    if (this.open?.turn !== turn || this.open.paths.length >= MAX_ROW_IMAGES) {
      const row = (this.rows.get(turn) ?? 0) + 1
      this.rows.set(turn, row)
      this.open = { turn, key: this.messages.pictureKey(turn, row), paths: [] }
      events.push(...this.endWords(turn, update.messageId, running, join))
    }
    this.open.paths.push(path)
    events.push({
      type: 'item.update',
      item: this.open.key,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: this.open.paths.map((each) => ({ type: 'image-ref', path: each }))
      },
      join
    })
    return events
  }

  private endWords(
    turn: string,
    messageId: string | null | undefined,
    running: string | undefined,
    join: ProviderTimelineJoin
  ): ProviderTimelineEvent[] {
    if (messageId) {
      const part = this.parts.get(messageId)
      this.parts.set(messageId, (part ?? 0) + 1)
      const words = part === undefined ? messageId : `${messageId}#after-picture-${part}`
      return [{ type: 'text.close', item: { id: acpNamedTextKey(words, 'assistant') }, join }]
    }
    const numbered = this.messages.closeOpen(turn, running)
    return [
      {
        type: 'text.close',
        item: numbered ? { id: numbered } : { stream: ACP_ANONYMOUS_TEXT_STREAM },
        join
      }
    ]
  }
}
