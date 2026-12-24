import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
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
  // 同一版本可能同时留在卸载日志和已提交的冲突库。取回成功后才一起确认。
  const copies = new Map<string, (() => unknown)[]>()
  const offer = (scope: string, raw: unknown, done: () => unknown) => {
    const draft = parseStoredNativeChatComposerDraft(raw)
    if (!draft) {
      return
    }
    const id = structuredAgentSessionPayloadFingerprint({
      method: 'draft-conflict',
      sessionId: scope,
      fields: { draft }
    })
    const existing = copies.get(id)
    if (existing) {
      existing.push(done)
      return
    }
    const actions = [done]
    copies.set(id, actions)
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
              .then(() => Promise.all(actions.map((acknowledge) => acknowledge())))
              .catch(() => offerThreadConflicts(thread))
          }
        }
      }
    )
  }
  for (const [id, { scope, draft }] of thread.conflicts) {
    offer(scope, draft, () => thread.dismiss(scope, id))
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
    offer(entry.scopeKey, value, () => acknowledgeThreadConflict(entry))
  }
}
