import { larkConversationExternalId } from './lark-message-text'
import {
  pairKey,
  hasPendingHandoff,
  readSnapshotFile,
  writeSnapshotFile,
  serializeSnapshot,
  type LarkPendingStatusCard,
  type LarkThreadRecord
} from './lark-state-codec'
export class LarkHandoffSnapshot {
  private savedKeys = new Set<string>()
  private unreadable = false
  constructor(private readonly filePath: string) {}
  async restore(
    threads: LarkThreadRecord[],
    pendingStatusCards: LarkPendingStatusCard[]
  ): Promise<void> {
    // 旧版会重写主快照并丢弃转派字段。仅恢复仍有原话题绑定的转派。
    const saved = await readSnapshotFile(`${this.filePath}.handoffs`).catch((error: unknown) => {
      console.warn('[lark] Could not back up handoff state', error)
      return { status: 'error' } as const
    })
    if (saved.status === 'error') {
      this.unreadable = true
      return
    }
    if (saved.status === 'ok') {
      const bindings = new Set(threads.map((t) => pairKey(t.appId, t.botId)))
      const ids = new Set(threads.map((t) => larkConversationExternalId(t.appId, t.threadId)))
      for (const t of saved.snapshot.threads) {
        const id = larkConversationExternalId(t.appId, t.threadId)
        if (!ids.has(id) && bindings.has(pairKey(t.appId, t.botId))) {
          threads.push(t)
          ids.add(id)
        }
      }
      // 附属文件先落盘，按消息 ID 后写覆盖主文件残留的旧进度。
      for (const card of saved.snapshot.pendingStatusCards ?? []) {
        if (card.singleCard && ids.has(card.externalId)) {
          this.savedKeys.add(pairKey(card.appId, card.messageId))
          pendingStatusCards.push(card)
        }
      }
    }
  }
  async save(snapshot: Parameters<typeof serializeSnapshot>[0]): Promise<void> {
    const threads = [...snapshot.threads]
    const cards = snapshot.pendingStatusCards
    // 一旦转派，整张卡留在附属文件直到结算，避免两次写入之间丢失尚未完成的回复。
    const active = cards.filter(
      (c) => hasPendingHandoff(c) || this.savedKeys.has(pairKey(c.appId, c.messageId))
    )
    const keys = new Set(active.map((c) => pairKey(c.appId, c.messageId)))
    if (this.unreadable && active.length) {
      // 保留新收到的消息和转派，不覆盖无法读取的旧文件，也不确认转派已安全写入。
      await writeSnapshotFile(this.filePath, serializeSnapshot({ ...snapshot, threads }))
      throw new Error('Cannot replace unreadable Lark handoffs')
    }
    const payload = serializeSnapshot({
      ...snapshot,
      threads,
      pendingStatusCards: cards.filter((c) => !keys.has(pairKey(c.appId, c.messageId)))
    })
    if (active.length || this.savedKeys.size) {
      const activeIds = new Set(active.map((c) => c.externalId))
      await writeSnapshotFile(
        `${this.filePath}.handoffs`,
        serializeSnapshot({
          threads: threads.filter((t) =>
            activeIds.has(larkConversationExternalId(t.appId, t.threadId))
          ),
          seenPeople: [],
          seenMessages: [],
          pendingStatusCards: active
        })
      )
      this.savedKeys = keys
    }
    await writeSnapshotFile(this.filePath, payload)
  }
}
