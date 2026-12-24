import { isPlainRecord } from '../../../../../shared/validation/plain-record'
import {
  parseStoredNativeChatComposerDraft,
  type StoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'
import type { NativeChatComposerDraftAddition } from './native-chat-composer-draft-addition'
import { parsePaneTransfer, type PaneTransfer } from './native-chat-pane-draft-revisions'
type EntryBase = {
  readonly revision?: number
  readonly scopeKey: string
  readonly at: number
  readonly run?: string
}
export type DraftEntry = EntryBase & {
  readonly draft: StoredNativeChatComposerDraft | null
  readonly transfer?: PaneTransfer
}
export type AdditionEntry = EntryBase & { readonly addition: NativeChatComposerDraftAddition }
export type JournalEntry = DraftEntry | AdditionEntry

// 解析旧格式日志和带版本的草稿变更。
export function parseEntry(entry: unknown, pane: boolean): JournalEntry[] {
  if (!isPlainRecord(entry)) {
    return []
  }
  const { scopeKey, draft, at, addition } = entry
  if (typeof scopeKey !== 'string' || typeof at !== 'number') {
    return []
  }
  const revision = typeof entry.revision === 'number' ? entry.revision : undefined
  const run = typeof entry.run === 'string' ? entry.run : undefined
  if (pane || !isPlainRecord(addition)) {
    const parsed = parseStoredNativeChatComposerDraft(draft)
    const transfer = pane ? parsePaneTransfer(scopeKey, entry.transfer) : undefined
    if (pane && (!transfer || (!parsed && draft !== null))) {
      return []
    }
    return [{ scopeKey, draft: parsed, at, run, transfer, revision }]
  }
  const parsed = parseStoredNativeChatComposerDraft({
    text: typeof addition.text === 'string' ? addition.text : '',
    document: addition.document,
    skillOrigin: addition.skillOrigin,
    pastedTextFiles: addition.pastedTextFiles,
    images: Array.isArray(addition.images) ? addition.images : [],
    savedAt: at
  })
  return parsed
    ? [
        {
          scopeKey,
          at,
          run,
          revision,
          addition: {
            text: parsed.text,
            images: parsed.images,
            document: parsed.document,
            ...(parsed.skillOrigin ? { skillOrigin: parsed.skillOrigin } : {}),
            pastedTextFiles: parsed.pastedTextFiles,
            ...(addition.fromUser === true ? { fromUser: true } : {}),
            ...(typeof addition.before === 'string' ? { before: addition.before } : {}),
            ...(Array.isArray(addition.fills)
              ? { fills: addition.fills.filter((id) => typeof id === 'string') }
              : {})
          }
        }
      ]
    : []
}
