import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { notesStatusText } from './native-chat-notes-reasons'
import type { NativeChatNotesEditor, NativeChatNotesStatus } from './use-native-chat-notes-editor'

/** The error line, focused when a hand-off fails. */
export const NATIVE_CHAT_NOTES_ERROR_ID = 'native-chat-notes-error'

/** The line by the toolbar, or null for none, so the toolbar makes room only when there is one. */
export function nativeChatNotesStatusLine({
  capturing,
  hint,
  ...line
}: React.ComponentProps<typeof NativeChatMediaNotesStatus> & {
  capturing: boolean
  hint: boolean
}): React.JSX.Element | null {
  const { editor } = line
  const { status } = editor
  // Never in a captured frame, nor over the line that says one is being captured.
  if (capturing) {
    return null
  }
  const removed = editor.canApplyRemovalUndo && (line.keepRemovalNotice || status !== null)
  if ((status && status.kind !== 'removed') || removed) {
    return <NativeChatMediaNotesStatus {...line} />
  }
  const started = editor.pending || editor.notes.length > 0
  return hint && !started ? <NativeChatMediaNotesHint /> : null
}

/** How to start, until there is a note. */
function NativeChatMediaNotesHint(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      role="status"
      className="h-6 max-w-full shrink-0 truncate rounded-lg bg-media-surface px-2.5 py-1 text-xs text-media-paper-foreground/85 shadow-floating backdrop-blur-md"
    >
      {t('components.native-chat.notes.hint', 'Click to pin, drag to box')}
    </p>
  )
}

/** One line by the toolbar, whether or not the notes panel is open: a removed note with Undo, a
 *  limit, or a failure with its ways out. */
export function NativeChatMediaNotesStatus({
  editor,
  inTab,
  keepRemovalNotice
}: {
  editor: NativeChatNotesEditor
  inTab: boolean
  /** The image can't be shown: Undo stays until it can. */
  keepRemovalNotice: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { status } = editor
  // Trying Close again after a failure: that is said, not the old failure.
  const retrying = editor.locked && status?.kind === 'error'
  const error = status?.kind === 'error' && !retrying ? status : null
  const showUndo = editor.canApplyRemovalUndo && (keepRemovalNotice || status?.kind === 'removed')
  return (
    <div
      // An error takes focus when it appears (a failed hand-off), so it is heard and seen.
      role={error ? 'alert' : 'status'}
      id={error ? NATIVE_CHAT_NOTES_ERROR_ID : undefined}
      tabIndex={status?.kind === 'error' ? -1 : undefined}
      className={cn(
        'pointer-events-auto flex min-h-6 shrink-0 max-w-[min(32rem,100%)] flex-wrap items-center justify-center gap-x-1 rounded-lg bg-media-surface pr-1 pl-2.5 text-xs text-media-paper-foreground shadow-floating backdrop-blur-md outline-none focus-visible:outline-2 focus-visible:outline-media-note',
        (error || status?.kind === 'frame-limit') && 'text-destructive'
      )}
    >
      <span className="py-1 pr-1.5">
        {retrying
          ? t('components.native-chat.notes.addingNotes', 'Adding notes to the message…')
          : error?.asking
            ? t('components.native-chat.notes.discardAll', 'Discard your notes?')
            : notesStatusText(t, status, editor.removedCount, inTab)}
      </span>
      {showUndo ? (
        <Button type="button" variant="media-dock-ghost" size="xs" onClick={editor.undo}>
          {t('components.native-chat.notes.undo', 'Undo')}
        </Button>
      ) : null}
      {error?.discard ? (
        <NotesErrorActions editor={editor} status={error} onDiscard={error.discard} />
      ) : null}
    </div>
  )
}

/** Discard closes without these notes, the only way they are dropped, so Copy notes sits beside it
 *  and it asks once. */
function NotesErrorActions({
  editor,
  status,
  onDiscard
}: {
  editor: NativeChatNotesEditor
  status: Extract<NativeChatNotesStatus, { kind: 'error' }>
  onDiscard: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const asking = status.asking === true
  const discard = useRef<HTMLButtonElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const asked = useRef(false)
  useEffect(() => {
    if (asking) {
      keep.current?.focus()
    } else if (asked.current) {
      discard.current?.focus()
    }
    asked.current = asking
  }, [asking])
  return (
    <span className="flex shrink-0 gap-1">
      {status.copy && !asking ? (
        <Button type="button" variant="media-dock-ghost" size="xs" onClick={status.copy}>
          {t('components.native-chat.notes.copyNotes', 'Copy notes')}
        </Button>
      ) : null}
      <Button
        ref={discard}
        type="button"
        variant="media-dock-ghost"
        size="xs"
        onClick={() => (asking ? onDiscard() : editor.setStatus({ ...status, asking: true }))}
      >
        {t('components.native-chat.notes.discard', 'Discard')}
      </Button>
      {asking ? (
        <Button
          ref={keep}
          type="button"
          variant="media-dock-ghost"
          size="xs"
          onClick={() => editor.setStatus({ ...status, asking: false })}
        >
          {t('components.native-chat.notes.keep', 'Keep')}
        </Button>
      ) : null}
    </span>
  )
}
