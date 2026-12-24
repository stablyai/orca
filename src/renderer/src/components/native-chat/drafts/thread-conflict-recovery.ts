import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraftStorage
} from './native-chat-composer-draft-storage'
import {
  acknowledgeThreadConflict,
  snapshotNativeChatComposerDraftJournal
} from './native-chat-composer-draft-journal'
import { withIndependentNativeChatComposerDraft } from './native-chat-composer-draft-addition'

// 冲突不能自动填入另一条会话。只有用户成功取回正文和附件地址后才消除副本。
export function offerThreadConflicts(
  thread: NonNullable<NativeChatComposerDraftStorage['thread']>
) {
  const offer = (id: string, raw: unknown, done: () => unknown) => {
    const draft = parseStoredNativeChatComposerDraft(raw)
    if (!draft) {
      return
    }
    const text = [
      draft.text,
      ...draft.images.map((image) => image.path || image.unavailableName),
      ...Object.values(draft.pastedTextFiles ?? {})
    ]
      .filter(Boolean)
      .join('\n')
    if (!text) {
      return
    }
    toast(
      translate(
        'threads.recoverDraft',
        'A conflicting draft was saved. Copy its text and attachment paths to recover it.'
      ),
      {
        id,
        duration: Infinity,
        action: {
          label: translate('threads.copyDraft', 'Copy draft'),
          onClick: () => {
            void navigator.clipboard
              .writeText(text)
              .then(done)
              .catch(() => offer(id, raw, done))
          }
        }
      }
    )
  }
  for (const [id, { scope, draft }] of thread.conflicts) {
    offer(id, draft, () => thread.dismiss(scope, id))
  }
  for (const entry of snapshotNativeChatComposerDraftJournal()) {
    if (
      !entry.scopeKey.startsWith('agent-session:') ||
      thread.journalSafe(entry.scopeKey, entry.revision) ||
      ('transfer' in entry && entry.transfer)
    ) {
      continue
    }
    const value =
      'draft' in entry
        ? entry.draft
        : {
            ...withIndependentNativeChatComposerDraft({ text: '', images: [] }, entry.addition),
            savedAt: entry.at
          }
    offer(JSON.stringify([entry.run, entry.scopeKey, entry.at]), value, () =>
      acknowledgeThreadConflict(entry)
    )
  }
}
