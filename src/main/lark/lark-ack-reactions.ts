// Tracks the OnIt reaction added to each inbound message so it can be removed once handled.
import type { LarkRestClient } from './lark-rest-client'

const ACK_REACTION_EMOJI = 'OnIt'

export class LarkAckReactions {
  /** `${appId}:${messageId}` → the reaction id ('' when adding it failed). */
  private readonly pending = new Map<string, Promise<string>>()

  constructor(private readonly getClient: (appId: string) => LarkRestClient | null) {}

  add(client: LarkRestClient, appId: string, messageId: string): void {
    this.pending.set(
      `${appId}:${messageId}`,
      client
        .addReaction(messageId, ACK_REACTION_EMOJI)
        .then(({ reactionId }) => reactionId)
        .catch(() => '')
    )
  }

  /** Best effort: removes the reactions added to the given messages. */
  async clear(appId: string, messageIds: readonly string[]): Promise<void> {
    const client = this.getClient(appId)
    await Promise.all(
      messageIds.map(async (messageId) => {
        const key = `${appId}:${messageId}`
        const reaction = this.pending.get(key)
        if (!reaction) {
          return
        }
        this.pending.delete(key)
        const reactionId = await reaction
        if (client && reactionId) {
          await client.deleteReaction(messageId, reactionId).catch(() => undefined)
        }
      })
    )
  }

  forgetApp(appId: string): void {
    const prefix = `${appId}:`
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix)) {
        this.pending.delete(key)
      }
    }
  }

  forgetAll(): void {
    this.pending.clear()
  }
}
