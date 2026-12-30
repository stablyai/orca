import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { ordinaryQuestion, type SavedQuestion } from '@/store/native-chat/drafts/saved-questions'
import { promptMarkersToImageReferences } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { nativeChatImageRowIds } from '../editor/native-chat-composer-image-references'
import {
  createNativeChatQueuedEditDraft,
  discardNativeChatQueuedEdit,
  nativeChatQueuedEditHeld,
  nativeChatQueuedEditInput,
  type NativeChatQueuedEditDraft
} from '../../queue/editing/native-chat-queued-edit-draft'
import type { QueuedMessageInlineEditor } from '../../queue/editing/native-chat-queued-edit-session'
import type { useSavedQuestions } from './use-saved-questions'
import { plainDocument, unsupportedQuestionNotice } from './save-composer-question'

type LocalEdit = { item: SavedQuestion; draft: NativeChatQueuedEditDraft }

export function useSavedQuestionEditor(
  sessionId: string | undefined,
  rows: readonly SavedQuestion[],
  change: ReturnType<typeof useSavedQuestions>['change'],
  focusComposer?: () => void
) {
  const [selection, setEdit] = useState<LocalEdit>()
  const edit = selection && rows.some((row) => row.id === selection.item.id) ? selection : undefined
  const current = useRef<LocalEdit | undefined>(undefined)
  const pending = useRef(false)
  const [saving, setSaving] = useState(false)
  const key = edit?.draft.scopeKey
  const value = useSyncExternalStore(
    (notify) => (key ? subscribeToNativeChatComposerDraft(key, notify) : () => {}),
    () => (key ? readNativeChatComposerDraft(key) : undefined)
  )
  const discard = useCallback(() => {
    if (current.current) {
      discardNativeChatQueuedEdit(current.current.draft)
      current.current = undefined
    }
  }, [])
  const close = () => {
    discard()
    setEdit(undefined)
    focusComposer?.()
  }
  useEffect(() => discard, [discard])
  // A different window may have removed the selected row. Its editor is already hidden.
  useEffect(() => {
    if (selection && !edit && current.current === selection) {
      discard()
    }
  }, [selection, edit, discard])
  const start = (item: SavedQuestion) => {
    if (!sessionId || current.current || item.operation) {
      return
    }
    const draft = createNativeChatQueuedEditDraft(
      {
        kind: 'message',
        role: 'user',
        blocks: [
          { type: 'text', text: item.text },
          ...(item.images ?? []).map((image) => ({ type: 'image-ref' as const, path: image.path }))
        ]
      },
      structuredAgentSessionDraftScopeKey(sessionId)
    )
    current.current = { item, draft }
    setEdit(current.current)
  }
  let editor: QueuedMessageInlineEditor | undefined
  if (edit && value && key) {
    const { item, draft } = edit
    const unsupported =
      !!value.skillOrigin ||
      !!(value.document && !plainDocument(value.document)) ||
      !!Object.keys(value.pastedTextFiles ?? {}).length
    const canSave =
      !unsupported &&
      ordinaryQuestion(value.text, item.images) &&
      !nativeChatQueuedEditHeld(draft, false)
    editor = {
      messageId: item.id,
      draftScopeKey: key,
      text: value.text,
      acquiring: false,
      imagesCapable: false,
      saving,
      canSave,
      saveBlockedReason: unsupported ? unsupportedQuestionNotice() : undefined,
      change: (text) => {
        if (!pending.current) {
          updateNativeChatComposerDraft(
            key,
            {
              text: promptMarkersToImageReferences(text, nativeChatImageRowIds(key)),
              document: undefined
            },
            'immediate'
          )
        }
      },
      save: () => {
        if (
          !canSave ||
          current.current !== edit ||
          pending.current ||
          readNativeChatComposerDraft(key) !== value
        ) {
          return
        }
        const { text } = nativeChatQueuedEditInput(draft, false, false)
        pending.current = true
        setSaving(true)
        void change({ kind: 'edit', item, text }).then((ok) => {
          pending.current = false
          if (current.current !== edit) {
            return
          }
          setSaving(false)
          if (ok) {
            close()
          }
        })
      },
      cancel: () => {
        if (!pending.current) {
          close()
        }
      }
    }
  }
  return { editor, start }
}
