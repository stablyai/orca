import { draftWriter } from './native-chat-thread-transfer'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftStorage
} from './native-chat-composer-draft-storage'
import {
  hasLocalChange,
  load,
  isNativeChatSetupDraft,
  installNativeChatDraftRecord,
  reconcileRestoredImageChecks,
  records,
  notifyScope
} from './native-chat-composer-draft-memory'
// 仅当本窗口没有未保存变更时才接收其他窗口的写入。
export function adoptForeignChange(message: unknown): void {
  if (
    message &&
    typeof message === 'object' &&
    'thread' in message &&
    message.thread === draftWriter
  ) {
    return
  }
  const scopeKey =
    typeof message === 'object' && message !== null && 'scopeKey' in message
      ? message.scopeKey
      : null
  if (
    !load.hydrated ||
    typeof scopeKey !== 'string' ||
    (!scopeKey.startsWith('agent-session:') && hasLocalChange(scopeKey))
  ) {
    return
  }
  const storage = nativeChatComposerDraftStorage()
  void readForeignDraft(storage, scopeKey)
    .then(() => {
      const thread = storage.thread
      if (thread?.receipts.size) {
        void import('./recover-thread-transfer').then(({ recoverThreadTransfers }) =>
          recoverThreadTransfers(storage)
        )
      }
      const pending = thread?.sending.get(scopeKey)
      if (pending) {
        void import('./thread-first-send').then(({ watchThreadSend }) => watchThreadSend(pending))
      }
    })
    .catch(() => {})
}

// 接管锁时末次广播可能已丢失。每次接收版本都要在同一轮读取中应用已解锁的正文。
export async function readForeignDraft(storage: NativeChatComposerDraftStorage, scopeKey: string) {
  const before = records.get(scopeKey)
  const clean = () => !hasLocalChange(scopeKey) && records.get(scopeKey) === before
  const value = await storage.read(scopeKey, clean)
  if (
    !clean() ||
    storage.thread?.protectedScope(scopeKey) ||
    (isNativeChatSetupDraft(scopeKey) && value != null)
  ) {
    return value
  }
  const draft = parseStoredNativeChatComposerDraft(value)
  if (draft) {
    reconcileRestoredImageChecks(scopeKey, draft.images, before?.images ?? [])
    installNativeChatDraftRecord(scopeKey, draft)
  } else {
    installNativeChatDraftRecord(scopeKey)
    reconcileRestoredImageChecks(scopeKey, [])
  }
  notifyScope(scopeKey)
  return value
}
