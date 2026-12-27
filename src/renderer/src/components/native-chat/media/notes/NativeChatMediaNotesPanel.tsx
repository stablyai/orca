import { useEffect, useRef } from 'react'
import { ChevronDown, PanelRightClose, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { notesCloseHint } from './native-chat-notes-reasons'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatNativeChatNoteTime,
  type NativeChatMediaNote,
  type NativeChatNoteTimeDigits
} from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'

/** The notes list, in the white card the viewer floats at the right (a bottom sheet when narrow). */
export function NativeChatMediaNotesPanel({
  editor,
  timeDigits,
  narrow,
  videoContext,
  compact = false,
  placementReason,
  onHide,
  onOpenNote,
  onEditorClosed
}: {
  editor: NativeChatNotesEditor
  /** Digits after the second that keep every noted frame's time apart. */
  timeDigits: NativeChatNoteTimeDigits
  narrow: boolean
  videoContext?: 'chat' | 'tab'
  /** Slimmer, beside a video in a mid-width window. */
  compact?: boolean
  placementReason?: string
  onHide: () => void
  /** Closes the list and opens the note beside its number. */
  onOpenNote: (id: string) => void
  /** Focus goes back to the media once Clear is answered. */
  onEditorClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { notes, pending, status } = editor
  const HideIcon = videoContext === 'tab' ? (narrow ? ChevronDown : PanelRightClose) : X
  const closeHint =
    (notes.length || editor.hasUnadded) && videoContext !== 'tab'
      ? notesCloseHint(t, videoContext, status)
      : null
  const title = t('components.native-chat.notes.title', 'Notes')
  const hint = narrow ? null : t('components.native-chat.notes.hint', 'Click to pin, drag to box')
  const timeOf = (note: NativeChatMediaNote): string | null =>
    note.time === undefined
      ? null
      : t('components.native-chat.notes.atTime', 'at {{time}}', {
          time: formatNativeChatNoteTime(note.time, timeDigits)
        })
  return (
    <section
      aria-label={title}
      className={cn(
        'flex flex-col bg-media-paper text-media-paper-foreground',
        // The sheet shrinks within its capped holder, so a long list scrolls within it.
        narrow
          ? 'min-h-0 rounded-t-xl border-t border-media-paper-border'
          : cn('min-h-0 rounded-xl shadow-floating', compact ? 'w-[260px] rounded-r-none' : 'w-80')
      )}
    >
      <header className="flex shrink-0 items-center gap-1.5 border-b border-media-paper-border py-2 pr-2 pl-3.5">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-sm text-media-paper-muted">{notes.length}</span>
        <span className="flex-1" />
        {notes.length > 1 || (placementReason && notes.length > 0) ? (
          <Button
            type="button"
            variant="media-paper-ghost"
            size="xs"
            onClick={() => editor.clear()}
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
          <HideIcon className="size-3.5" />
        </Button>
      </header>
      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 py-1.5 empty:hidden">
        {notes.length === 0 && !pending && !placementReason ? (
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
      {placementReason || closeHint || (hint && (pending || notes.length > 0)) ? (
        <p className="shrink-0 border-t border-media-paper-border px-3.5 py-2 text-xs text-media-paper-muted">
          {placementReason ? <span role="status">{placementReason}</span> : hint}
          {closeHint ? <span className="block">{closeHint}</span> : null}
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
