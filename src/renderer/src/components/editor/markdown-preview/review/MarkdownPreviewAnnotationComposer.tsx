import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { createListenerSet } from '#shared/collections/listener-set'
import { CornerDownLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatMarkdownReviewNotes,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import { installOpenDraftAddReviewNoteGuard } from '../../commands/editor-shortcuts'
import { useActiveEditorTransientDraft } from '../../../diff-comments/active-diff-comment-drafts'
import { DiffCommentQuote } from '../../../diff-comments/DiffCommentQuote'
import { NotesSendMenu } from '../../review-note-delivery/NotesSendMenu'
import { runWithFinally } from '@/lib/run-with-finally'

export function MarkdownPreviewSingleNoteSendMenu({
  owner,
  worktreeId,
  filePath,
  content,
  note,
  modeSlot,
  onDelivered
}: {
  owner: DiffCommentOwner | null
  worktreeId: string
  filePath: string
  content: string
  note: MarkdownReviewNote
  modeSlot: string
  onDelivered: (notes: readonly MarkdownReviewNote[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NotesSendMenu
      owner={owner}
      worktreeId={worktreeId}
      groupId={worktreeId}
      modeIdParts={['markdown-notes', worktreeId, filePath, modeSlot, note.id]}
      scopes={[
        {
          id: 'note',
          label: t('auto.components.editor.MarkdownPreview.f37b98999e', 'This note'),
          notes: note.sentAt ? [] : [note],
          formatPrompt: (notes) => formatMarkdownReviewNotes(notes, content)
        }
      ]}
      targetModeLabel={t('auto.components.editor.NotesSendMenu.thisNote', 'This note')}
      triggerClassName="orca-diff-comment-pill-btn"
      disabledTooltip={t(
        'auto.components.editor.NotesSendMenu.noteAlreadySent',
        'Note already sent'
      )}
      onDelivered={onDelivered}
    />
  )
}

type NoteTarget = {
  blockKey: string
  text: string
  quote?: string
  onSubmit: (body: string) => Promise<boolean>
}
type Slot = NoteTarget & { element: HTMLElement }

// A draft belongs to one preview, even if React replaces its row during a refresh.
export function createMarkdownPreviewDraft(key: string, owner: string, file: string) {
  const range = `${key.split(':', 2).join(':')}:`
  const listeners = createListenerSet()
  const slots = new Set<Slot>()
  let initial: Pick<NoteTarget, 'text' | 'quote'> | undefined
  const matching = () => [...slots].filter((slot) => slot.text === initial?.text)
  let originalCount = 0
  return {
    key: JSON.stringify([owner, file, key]),
    matches: (blockKey: string) => blockKey.startsWith(range),
    subscribe: (listener: () => void) => {
      // Refs for all peers are attached before the first subscription.
      originalCount ||= matching().length
      return listeners.subscribe(listener)
    },
    current: () => {
      const peers = matching()
      if (originalCount > 1 && peers.length !== originalCount) {
        return
      }
      return peers.length === 1 ? peers[0] : peers.find((slot) => slot.blockKey === key)
    },
    original: () => initial,
    blockKey: key,
    slot: (target: NoteTarget) => (element: HTMLDivElement | null) => {
      if (!element) {
        return
      }
      if (!initial && target.blockKey === key) {
        initial = { text: target.text, quote: target.quote }
      }
      const slot = { ...target, element }
      slots.add(slot)
      listeners.notify()
      return () => {
        slots.delete(slot)
        listeners.notify()
      }
    }
  }
}

export function MarkdownPreviewDraft({
  draft,
  onCancel
}: {
  draft: ReturnType<typeof createMarkdownPreviewDraft>
  onCancel: () => void
}) {
  const target = useSyncExternalStore(draft.subscribe, draft.current)
  const original = draft.original()
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const markerRef = useRef<HTMLSpanElement | null>(null)
  const focused = useRef(false)
  useActiveEditorTransientDraft(true, markerRef)
  const composerRef = useCallback((composer: HTMLDivElement | null) => {
    if (!composer) {
      return
    }
    const removeGuard = installOpenDraftAddReviewNoteGuard(composer)
    return () => {
      removeGuard()
      if (
        composer.contains(document.activeElement) &&
        composer.closest('[data-annotation-focused]')
      ) {
        composer.closest<HTMLElement>('.markdown-preview')?.focus({ preventScroll: true })
      }
    }
  }, [])
  const focusTextareaRef = useCallback((textarea: HTMLTextAreaElement | null): void => {
    if (textarea && (!focused.current || document.activeElement === document.body)) {
      textarea.focus()
      focused.current = true
    }
  }, [])
  const quote = original?.quote
  const onSubmit = target?.onSubmit
  const trimmed = body.trim()

  const submit = async (): Promise<void> => {
    if (!onSubmit || submitting || !trimmed) {
      return
    }
    setSubmitting(true)
    await runWithFinally(
      async () => {
        const ok = await onSubmit(trimmed)
        if (!mountedRef.current) {
          return
        }
        if (ok) {
          setBody('')
        }
      },
      () => {
        if (mountedRef.current) {
          setSubmitting(false)
        }
      }
    )
  }

  const editor = (
    <div
      ref={composerRef}
      className="markdown-annotation-composer"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="orca-diff-comment-popover-label">
        {target
          ? t('auto.components.editor.MarkdownPreview.b1bfc04034', 'Selected text')
          : t(
              'editor.markdownPreview.blockChanged',
              'Block changed. Copy your draft before closing.'
            )}
      </div>
      <DiffCommentQuote quote={quote} />
      <ImeTextarea
        ref={focusTextareaRef}
        className="orca-diff-comment-popover-textarea"
        placeholder={t('auto.components.editor.MarkdownPreview.d737791433', 'Add note for the AI')}
        value={body}
        readOnly={submitting}
        onChange={(event) => {
          setBody(event.target.value)
          const el = event.currentTarget
          el.style.height = 'auto'
          el.style.height = `${Math.min(el.scrollHeight, 240)}px`
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            if (submitting) {
              return
            }
            onCancel()
            return
          }
          if (
            event.key === 'Enter' &&
            !event.nativeEvent.isComposing &&
            !event.shiftKey &&
            !event.altKey
          ) {
            event.preventDefault()
            void submit()
          }
        }}
        rows={3}
      />
      <div className="orca-diff-comment-popover-footer">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
          {t('auto.components.editor.MarkdownPreview.e4683f70c4', 'Cancel')}
        </Button>
        <Button
          size="sm"
          onClick={() => void submit()}
          disabled={!onSubmit || submitting || !trimmed}
        >
          {submitting
            ? t('auto.components.editor.MarkdownPreview.d652c87c91', 'Saving…')
            : t('auto.components.editor.MarkdownPreview.13f94d760c', 'Add note')}
          {!submitting && <CornerDownLeft className="ml-1 size-3 opacity-70" />}
        </Button>
      </div>
    </div>
  )
  return (
    <>
      <span
        hidden
        ref={markerRef}
        data-annotation-draft-key={draft.blockKey}
        data-orca-export-hide="true"
      />
      {target
        ? createPortal(editor, target.element)
        : original && <div data-orca-export-hide="true">{editor}</div>}
    </>
  )
}
