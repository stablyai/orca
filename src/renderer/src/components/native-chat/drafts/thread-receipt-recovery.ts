import { readForeignDraft } from './draft-broadcast'
import { lockThreadEditors } from './thread-editor-lease'
import type { NativeChatComposerDraftStorage } from './native-chat-composer-draft-storage'
import type { Receipt } from './thread-draft-receipts'

const recovering = new Set<string>()
// 广播可能早于原窗口退出。排队取得双端锁后重读同一回执，不能使用等待前的阶段。
export async function afterTransferOwner(
  storage: NativeChatComposerDraftStorage,
  receipt: Receipt,
  reconcile: (current: Receipt, values: unknown[]) => Promise<void>
) {
  const { from, to, id } = receipt
  if (recovering.has(id)) {
    return
  }
  recovering.add(id)
  try {
    await lockThreadEditors(
      from,
      to,
      async () => {
        const values = await Promise.all([from, to].map((key) => readForeignDraft(storage, key)))
        const current = storage.thread?.receipts.get(id)
        if (current && current.from === from && current.to === to) {
          await reconcile(current, values)
        }
      },
      true
    )
  } finally {
    recovering.delete(id)
  }
}

// 丢失响应时保留回执。只有明确拒绝且没有离开才返回源页。
export async function resolveRetirement(
  retire: () => Promise<{ retired?: boolean }>,
  active: () => boolean,
  restore: () => void
) {
  const { retired } = await retire().catch(() => ({ retired: undefined }))
  if (retired === false && active()) {
    restore()
  }
  return retired
}
