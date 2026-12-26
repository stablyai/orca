import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { DraftSubmission } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  sameNativeChatComposerDraftDocument,
  sameNativeChatComposerDraftImages
} from '@/store/native-chat/drafts/native-chat-composer-draft-comparison'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { captureNativeChatComposerVimSend } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'

export function applyNativeChatStructuredDraftHandoff(
  left: NativeChatComposerDraft,
  {
    draftScopeKey,
    completeAddition,
    backgroundCommand,
    isComposing,
    setDraft,
    setCaret,
    clearSkillOrigin
  }: {
    draftScopeKey: string
    completeAddition: boolean
    backgroundCommand: boolean
    isComposing: () => boolean
    setDraft: (text: string) => void
    setCaret: (position: number) => void
    clearSkillOrigin: () => void
  }
): void {
  if (completeAddition) {
    const addition = { ...left, document: left.document }
    updateNativeChatComposerDraft(draftScopeKey, addition, 'immediate')
  }
  if (backgroundCommand) {
    if (!completeAddition) {
      const remaining = { text: left.text, document: undefined, images: left.images }
      updateNativeChatComposerDraft(draftScopeKey, remaining, 'immediate')
    }
    return
  }
  updateNativeChatComposerDraft(draftScopeKey, { images: left.images }, 'immediate')
  // A live composition owns the field, which keeps only what it composed once cleared.
  const composing = isComposing()
  setDraft(composing ? '' : left.text)
  setCaret(composing ? 0 : left.text.length)
  clearSkillOrigin()
}

export function trackNativeChatStructuredDraftHandoff(
  draftScopeKey: string,
  submission: DraftSubmission,
  consume: () => void
) {
  const acceptVimSend = captureNativeChatComposerVimSend(draftScopeKey)
  let editedAfterClear = false
  return {
    onPending() {
      consume()
      if (!submission.clearedDraft) {
        return
      }
      const stopObservingAppend = submission.stopObserving
      const cleared = readNativeChatComposerDraft(draftScopeKey)
      const stopObservingEdits = subscribeToNativeChatComposerDraft(draftScopeKey, () => {
        const current = readNativeChatComposerDraft(draftScopeKey)
        editedAfterClear ||=
          current.text !== cleared.text ||
          !sameNativeChatComposerDraftDocument(current.document, cleared.document) ||
          !sameNativeChatComposerDraftImages(current.images, cleared.images)
      })
      submission.stopObserving = () => {
        stopObservingAppend()
        stopObservingEdits()
      }
    },
    accept() {
      consume()
      if (submission.draft && submission.clearedDraft && !editedAfterClear) {
        acceptVimSend()
      }
    }
  }
}
