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
  private hasHandoffFile = false
  constructor(private readonly filePath: string) {}
  async restore(
    threads: LarkThreadRecord[],
    pendingStatusCards: LarkPendingStatusCard[]
  ): Promise<boolean> {
    // 旧版会重写主快照并丢弃转派字段。仅恢复仍有原话题绑定的转派。
    const saved = await readSnapshotFile(`${this.filePath}.handoffs`)
    if (saved.status === 'error') {
      return false
    }
    if (saved.status === 'ok') {
      this.hasHandoffFile = true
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
        if (hasPendingHandoff(card) && ids.has(card.externalId)) {
          pendingStatusCards.push(card)
        }
      }
    }
    return true
  }
  async save(snapshot: Parameters<typeof serializeSnapshot>[0]): Promise<void> {
    const threads = [...snapshot.threads]
    const cards = snapshot.pendingStatusCards
    const payload = serializeSnapshot({
      ...snapshot,
      threads,
      pendingStatusCards: cards.filter((c) => !hasPendingHandoff(c))
    })
    const active = cards.filter(hasPendingHandoff)
    // 先保存新增转派，再允许发件箱确认。没有转派的普通安装无需写第二个文件。
    if (active.length || this.hasHandoffFile) {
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
      this.hasHandoffFile = true
    }
    await writeSnapshotFile(this.filePath, payload)
  }
}
