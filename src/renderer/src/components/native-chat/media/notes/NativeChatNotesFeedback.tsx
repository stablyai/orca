import { notesCloseHint, notesStatusText } from './native-chat-notes-reasons'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'

export const NATIVE_CHAT_NOTES_ERROR_ID = 'native-chat-notes-error'

export function NativeChatNotesFeedback({
  editor,
  narrow,
  videoContext,
  keepRemovalNotice,
  placementReason
}: {
  editor: NativeChatNotesEditor
  narrow: boolean
  videoContext?: 'chat' | 'tab'
  keepRemovalNotice: boolean
  placementReason?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { notes, pending, status, removedCount: count } = editor
  const showUndo = editor.canApplyRemovalUndo && (keepRemovalNotice || status?.kind === 'removed')
  const copyImageNotes = status?.kind === 'error' && !videoContext ? status.copy : undefined
  let closeHint: string | null = null
  if (notes.length && videoContext !== 'tab') {
    if (videoContext === 'chat') {
      closeHint = notesCloseHint(t, videoContext)
    } else if (copyImageNotes) {
      closeHint = t(
        'components.native-chat.notes.pasteLocations',
        'Paste the copied notes and positions into a message.'
      )
    } else if (status?.kind !== 'error') {
      closeHint = t(
        'components.native-chat.notes.finishDraft',
        'Done adds notes to your draft if available.'
      )
    }
  }
  const hint = narrow ? null : t('components.native-chat.notes.hint', 'Click to pin, drag to box')

  return (
    <>
      {(status && status.kind !== 'removed') || showUndo ? (
        <div
          // An error takes focus when it appears (a failed hand-off), so it is heard and seen.
          role={status?.kind === 'error' ? 'alert' : 'status'}
          id={status?.kind === 'error' ? NATIVE_CHAT_NOTES_ERROR_ID : undefined}
          tabIndex={status?.kind === 'error' ? -1 : undefined}
          className={cn(
            // Focused by code so it is heard (role alert), and seen: the outline is drawn inside the
            // line, rounded, so it stays within the card's rounded corners.
            'flex shrink-0 flex-wrap items-center gap-2 border-t border-media-paper-border px-3.5 py-1.5 text-xs outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-media-note',
            status?.kind === 'error' || status?.kind === 'frame-limit' ? 'text-destructive' : ''
          )}
        >
          <span className="grow basis-40">
            {notesStatusText(t, status, count, videoContext === 'tab')}
          </span>
          {showUndo ? (
            <Button type="button" variant="media-paper-ghost" size="xs" onClick={editor.undo}>
              {t('components.native-chat.notes.undo', 'Undo')}
            </Button>
          ) : null}
          {status?.kind === 'error' && status.discard ? (
            <span className="-ml-2 flex flex-wrap gap-1">
              {copyImageNotes ? (
                <Button
                  type="button"
                  variant="media-paper"
                  size="xs"
                  aria-disabled={editor.locked || undefined}
                  onClick={() => copyImageNotes(true)}
                >
                  {t('components.native-chat.notes.copyAndClose', 'Copy and close')}
                </Button>
              ) : null}
              {status.copy ? (
                <Button
                  type="button"
                  variant="media-paper-ghost"
                  size="xs"
                  onClick={() => status.copy?.()}
                >
                  {t('components.native-chat.notes.copyNotes', 'Copy notes')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="media-paper-ghost"
                size="xs"
                aria-disabled={editor.locked || undefined}
                onClick={status.discard}
              >
                {t('components.native-chat.notes.discard', 'Discard')}
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
      {placementReason || closeHint || (hint && (pending || notes.length > 0)) ? (
        <p className="shrink-0 border-t border-media-paper-border px-3.5 py-2 text-xs text-media-paper-muted">
          {placementReason ? <span role="status">{placementReason}</span> : hint}
          {closeHint ? <span className="block">{closeHint}</span> : null}
        </p>
      ) : null}
    </>
  )
}
