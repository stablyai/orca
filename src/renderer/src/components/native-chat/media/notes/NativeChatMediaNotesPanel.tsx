import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  formatNativeChatNoteTime,
  type NativeChatMediaNote,
  type NativeChatNoteTimeDigits
} from './native-chat-media-notes'
import type { NativeChatNotesEditor, NativeChatNotesStatus } from './use-native-chat-notes-editor'

/** The notes list, in a small card over the picture. Arrow keys go from note to note. */
export function NativeChatMediaNotesPanel({
  editor,
  timeDigits,
  videoContext,
  onHide,
  onOpenNote,
  onEditorClosed
}: {
  editor: NativeChatNotesEditor
  /** Digits after the second that keep every noted frame's time apart. */
  timeDigits: NativeChatNoteTimeDigits
  videoContext?: 'chat' | 'tab'
  onHide: () => void
  /** Closes the list and opens the note beside its number. */
  onOpenNote: (id: string) => void
  /** Focus goes back to the media once Clear is answered. */
  onEditorClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { notes, pending, status } = editor
  const closeHint =
    (notes.length || editor.hasUnadded) && videoContext !== 'tab'
      ? notesCloseHint(t, videoContext, status)
      : null
  const title = t('components.native-chat.notes.title', 'Notes')
  const rows = useRef<HTMLDivElement>(null)
  useEffect(() => rows.current?.querySelector('button')?.focus(), [])
  const timeOf = (note: NativeChatMediaNote): string | null =>
    note.time === undefined
      ? null
      : t('components.native-chat.notes.atTime', 'at {{time}}', {
          time: formatNativeChatNoteTime(note.time, timeDigits)
        })
  return (
    <section
      aria-label={title}
      // Never taller than the room above the toolbar, which is below the middle of the window.
      className="flex max-h-[min(18rem,42vh)] w-[280px] max-w-[calc(100vw-1.5rem)] flex-col rounded-xl border border-media-paper-border bg-media-paper text-media-paper-foreground shadow-floating"
    >
      <header className="flex shrink-0 items-center gap-1.5 border-b border-media-paper-border py-2 pr-2 pl-3.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-sm text-media-paper-muted">{notes.length}</span>
        <span className="flex-1" />
        {notes.length > 1 ? (
          <Button
            type="button"
            variant="media-paper-ghost"
            size="xs"
            onClick={() => {
              editor.clear()
              onHide()
            }}
          >
            {t('components.native-chat.notes.clear', 'Clear')}
          </Button>
        ) : null}
        <Button
          type="button"
          aria-label={t('components.native-chat.notes.hide', 'Hide notes')}
          aria-keyshortcuts="Shift+C"
          // The shortcut belongs to Hide, so it is named here and not beside Clear.
          title={`${t('components.native-chat.notes.hide', 'Hide notes')} (${isMacPlatform() ? '⇧C' : '⇧+C'})`}
          onClick={onHide}
          variant="media-paper-ghost"
          size="icon-xs"
        >
          <X className="size-3.5" />
        </Button>
      </header>
      <div
        ref={rows}
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-1.5 empty:hidden"
        onKeyDown={(event) => {
          const to = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
          const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-note-row]')]
          const at = event.target instanceof HTMLElement ? all.indexOf(event.target) : -1
          if (to && at !== -1) {
            event.preventDefault()
            all[at + to]?.focus()
          }
        }}
      >
        {notes.length === 0 && !pending ? (
          <p className="px-1.5 py-1 text-sm leading-relaxed text-media-paper-muted">
            {t('components.native-chat.notes.emptyPin', 'Click to pin a spot')}
            <br />
            {t('components.native-chat.notes.emptyBox', 'Drag to box an area')}
          </p>
        ) : null}
        {notes.map((note) => (
          <NoteRow
            key={note.id}
            note={note}
            time={timeOf(note)}
            editor={editor}
            onOpen={() => onOpenNote(note.id)}
          />
        ))}
        {editor.confirmClear ? <ConfirmClear editor={editor} onCleared={onEditorClosed} /> : null}
      </div>
      {closeHint ? (
        <p className="shrink-0 border-t border-media-paper-border px-3.5 py-2 text-xs text-media-paper-muted">
          {closeHint}
        </p>
      ) : null}
    </section>
  )
}

function NoteRow({
  note,
  time,
  editor,
  onOpen
}: {
  note: NativeChatMediaNote
  time: string | null
  editor: NativeChatNotesEditor
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="group/note relative flex items-start gap-2 rounded-md p-1.5 hover:bg-media-paper-hover focus-within:bg-media-paper-hover">
      <NoteNumber number={note.number} />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          data-note-row=""
          onClick={onOpen}
          aria-label={t('components.native-chat.notes.editNote', 'Edit note {{number}}: {{text}}', {
            number: note.number,
            text: note.text
          })}
          className="block w-full rounded text-left text-sm whitespace-pre-wrap break-words focus-visible:outline-2 focus-visible:outline-media-note"
        >
          {note.text}
        </button>
        {time ? <div className="text-xs text-media-paper-muted">{time}</div> : null}
      </div>
      {/* Laid over the row's end, so the note text keeps the full width until it is needed. */}
      <span className="absolute top-1 right-1 opacity-0 group-hover/note:opacity-100 group-focus-within/note:opacity-100">
        <Button
          type="button"
          variant="media-paper"
          size="xs"
          onClick={() => editor.remove(note.id)}
          aria-label={t('components.native-chat.notes.removeNote', 'Remove note {{number}}', {
            number: note.number
          })}
        >
          {t('components.native-chat.notes.remove', 'Remove')}
        </Button>
      </span>
    </div>
  )
}

function NoteNumber({ number }: { number: number }): React.JSX.Element {
  return (
    <span className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-media-note text-2xs font-semibold text-media-note-foreground">
      {number}
    </span>
  )
}

/** Asked by Clear alone: every other way out of a note keeps its words. */
function ConfirmClear({
  editor,
  onCleared
}: {
  editor: NativeChatNotesEditor
  onCleared: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => keep.current?.focus(), [])
  const clear = (draft: 'keep' | 'drop'): void => {
    editor.clear(draft)
    onCleared()
  }
  const number = editor.pending?.number ?? editor.editing?.number ?? 0
  const message = editor.pending
    ? t('components.native-chat.notes.notAdded', 'Note {{number}} isn’t added yet.', { number })
    : t('components.native-chat.notes.notSaved', 'Your change to note {{number}} isn’t saved.', {
        number
      })
  return (
    <div
      role="alertdialog"
      aria-label={message}
      className="my-1.5 rounded-lg border border-status-warning-border bg-status-warning-background p-2 text-xs text-media-paper-foreground"
    >
      {message}
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <Button
          ref={keep}
          type="button"
          variant="media-note"
          size="xs"
          onClick={() => clear('keep')}
        >
          {editor.pending
            ? t('components.native-chat.notes.addNote', 'Add note')
            : t('components.native-chat.notes.save', 'Save')}
        </Button>
        <Button type="button" variant="media-paper" size="xs" onClick={() => clear('drop')}>
          {t('components.native-chat.notes.discard', 'Discard')}
        </Button>
        <Button
          type="button"
          variant="media-paper"
          size="xs"
          onClick={() => editor.setConfirmClear(false)}
        >
          {t('components.native-chat.notes.keepEditing', 'Keep editing')}
        </Button>
      </div>
    </div>
  )
}

/** What closing does with the notes. */
function notesCloseHint(
  t: Translate,
  videoContext?: 'chat',
  status?: NativeChatNotesStatus | null
): string {
  if (status?.kind === 'error' && status.copy) {
    return t(
      'components.native-chat.notes.copyToRecover',
      'Copy notes, paste them somewhere safe, then Discard to close.'
    )
  }
  if (videoContext === 'chat') {
    return t('components.native-chat.notes.draftOnly', 'Notes go to your draft. Nothing is sent.')
  }
  return t('components.native-chat.notes.closeAdds', 'Added to your message when you close')
}
