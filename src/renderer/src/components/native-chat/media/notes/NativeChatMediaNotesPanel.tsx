import { useEffect, useRef } from 'react'
import { Check, ChevronDown, PanelRightClose, Trash2, X } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** The panel's error line, focused when a hand-off fails. */
export const NATIVE_CHAT_NOTES_ERROR_ID = 'native-chat-notes-error'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import { notesCloseHint, notesStatusText } from './native-chat-notes-reasons'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatNativeChatNoteTime,
  NATIVE_CHAT_NOTE_TEXT_MAX,
  type NativeChatMediaNote,
  type NativeChatNoteTimeDigits
} from './native-chat-media-notes'
import { nativeChatNotesWithUnadded } from './native-chat-notes-copy'
import type { NativeChatNotesEditor, NativeChatNotesStatus } from './use-native-chat-notes-editor'

/** The note editor shows its length from here on. */
const NOTE_TEXT_WARN = NATIVE_CHAT_NOTE_TEXT_MAX - 200

/** The notes list and its editor, in the white card the viewer floats at the right (a bottom sheet when narrow). */
export function NativeChatMediaNotesPanel({
  editor,
  timeDigits,
  narrow,
  videoContext,
  compact = false,
  keepRemovalNotice = false,
  placementReason,
  onHide,
  onEditorClosed
}: {
  editor: NativeChatNotesEditor
  /** Digits after the second that keep every noted frame's time apart. */
  timeDigits: NativeChatNoteTimeDigits
  narrow: boolean
  videoContext?: 'chat' | 'tab'
  /** Slimmer, beside a video in a mid-width window. */
  compact?: boolean
  keepRemovalNotice?: boolean
  placementReason?: string
  onHide: () => void
  /** Focus goes back to the media once the editor closes. */
  onEditorClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { notes, pending, editing, status, removedCount: count } = editor
  const showUndo = editor.canApplyRemovalUndo && (keepRemovalNotice || status?.kind === 'removed')
  const HideIcon = videoContext === 'tab' ? (narrow ? ChevronDown : PanelRightClose) : X
  // A failed Close says how to recover even when the only note is still being typed.
  const recovering = status?.kind === 'error' && Boolean(status.copy)
  const closeHint =
    (notes.length || recovering) && videoContext !== 'tab'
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
        {notes.map((note) =>
          editing?.id === note.id ? (
            <NoteEditor
              key={note.id}
              editor={editor}
              note={note}
              time={timeOf(note)}
              onClosed={onEditorClosed}
            />
          ) : (
            <NoteRow key={note.id} note={note} time={timeOf(note)} editor={editor} />
          )
        )}
        {pending ? (
          <NoteEditor
            editor={editor}
            note={pending}
            showDiscard={Boolean(placementReason && notes.length === 0)}
            time={timeOf(pending)}
            onClosed={onEditorClosed}
          />
        ) : null}
        {editor.confirmClear ? <ConfirmClear editor={editor} onCleared={onEditorClosed} /> : null}
      </div>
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
            {status?.kind === 'error' && status.asking
              ? t('components.native-chat.notes.discardAll', 'Discard {{count}} notes?', {
                  count: nativeChatNotesWithUnadded(editor).length,
                  defaultValue_one: 'Discard {{count}} note?'
                })
              : notesStatusText(t, status, count, videoContext === 'tab')}
          </span>
          {showUndo ? (
            <Button type="button" variant="media-paper-ghost" size="xs" onClick={editor.undo}>
              {t('components.native-chat.notes.undo', 'Undo')}
            </Button>
          ) : null}
          {status?.kind === 'error' && status.discard ? (
            <NotesErrorActions editor={editor} status={status} onDiscard={status.discard} />
          ) : null}
        </div>
      ) : null}
      {placementReason || closeHint || (hint && (pending || notes.length > 0)) ? (
        <p className="shrink-0 border-t border-media-paper-border px-3.5 py-2 text-xs text-media-paper-muted">
          {placementReason ? <span role="status">{placementReason}</span> : hint}
          {closeHint ? <span className="block">{closeHint}</span> : null}
        </p>
      ) : null}
    </section>
  )
}

/** Discard closes without these notes, the only way they are dropped, so Copy notes sits beside it
 *  and it asks once. Both wait while Close is adding them again (still focusable). */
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
    // Short of 10rem they wrap below the text, labels in line with it (-ml-2: padding).
    <span className="-ml-2 flex shrink-0 gap-1">
      {status.copy && !asking ? (
        <Button type="button" variant="media-paper-ghost" size="xs" onClick={status.copy}>
          {t('components.native-chat.notes.copyNotes', 'Copy notes')}
        </Button>
      ) : null}
      <Button
        ref={discard}
        type="button"
        variant="media-paper-ghost"
        size="xs"
        aria-disabled={editor.locked || undefined}
        onClick={() => (asking ? onDiscard() : editor.setStatus({ ...status, asking: true }))}
      >
        {t('components.native-chat.notes.discard', 'Discard')}
      </Button>
      {asking ? (
        <Button
          ref={keep}
          type="button"
          variant="media-paper-ghost"
          size="xs"
          onClick={() => editor.setStatus({ ...status, asking: false })}
        >
          {t('components.native-chat.notes.keep', 'Keep')}
        </Button>
      ) : null}
    </span>
  )
}

function NoteRow({
  note,
  time,
  editor
}: {
  note: NativeChatMediaNote
  time: string | null
  editor: NativeChatNotesEditor
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="group/note relative flex items-start gap-2 rounded-md p-1.5 hover:bg-media-paper-hover focus-within:bg-media-paper-hover">
      <NoteNumber number={note.number} />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={() => editor.open(note.id)}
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

function NoteEditor({
  editor,
  note,
  time,
  showDiscard,
  onClosed
}: {
  editor: NativeChatNotesEditor
  note: NativeChatMediaNote
  time: string | null
  showDiscard?: boolean
  onClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const adding = editor.pending?.id === note.id
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = ref.current
    if (field) {
      field.focus({ preventScroll: true })
      field.setSelectionRange(field.value.length, field.value.length)
      field.closest('[data-note-editor]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [note.id])
  const canCommit = adding ? editor.draftText.trim() !== '' : editor.hasUnadded
  // Undo brings the note back, with its words as they were typed.
  const discard = (): void => {
    if (adding) {
      editor.discardPending()
    } else {
      editor.remove(note.id)
    }
    onClosed()
  }
  const { number } = note
  const discardLabel = adding
    ? t('components.native-chat.notes.discardNew', 'Discard note {{number}}', { number })
    : t('components.native-chat.notes.removeNote', 'Remove note {{number}}', { number })
  const heading = adding
    ? t('components.native-chat.notes.newNote', 'New note')
    : t('components.native-chat.notes.noteNumber', 'Note {{number}}', { number })
  return (
    <div
      data-note-editor=""
      className="my-1.5 rounded-lg border border-media-paper-border bg-media-paper p-2 focus-within:border-media-note focus-within:ring-1 focus-within:ring-media-note"
    >
      <div className="mb-1 flex items-center gap-1.5 text-xs text-media-paper-muted">
        <NoteNumber number={number} />
        <span>{time ? `${heading} ${time}` : heading}</span>
        <span className="flex-1" />
        <Button
          type="button"
          onClick={discard}
          aria-label={discardLabel}
          title={discardLabel}
          variant="media-paper-ghost"
          size={showDiscard ? 'xs' : 'icon-xs'}
        >
          {showDiscard ? discardLabel : <Trash2 className="size-3.5" />}
        </Button>
      </div>
      <textarea
        ref={ref}
        rows={2}
        value={editor.draftText}
        // While Close makes the marked image from the notes, they can't change; the note says so.
        readOnly={editor.locked}
        aria-label={heading}
        placeholder={t('components.native-chat.notes.placeholder', 'Add a note')}
        maxLength={NATIVE_CHAT_NOTE_TEXT_MAX}
        onChange={(event) => editor.setDraftText(event.target.value)}
        onKeyDown={(event) => {
          if (isImeCompositionKeyDown(event)) {
            return
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
            event.preventDefault()
            if (canCommit && editor.commit()) {
              onClosed()
            }
          }
        }}
        className="w-full resize-none bg-transparent text-sm text-media-paper-foreground outline-none placeholder:text-media-paper-muted"
      />
      <div className="flex items-center justify-end gap-2">
        {/* Near the limit, how much room is left, so text that stops going in isn't a surprise. */}
        {editor.draftText.length >= NOTE_TEXT_WARN ? (
          <span className="text-xs text-media-paper-muted tabular-nums">
            {editor.draftText.length} / {NATIVE_CHAT_NOTE_TEXT_MAX}
          </span>
        ) : null}
        <Button
          type="button"
          variant="media-note"
          size="icon-toolbar"
          disabled={!canCommit}
          // Locked while Close makes the marked image: still focusable, so focus isn't dropped.
          aria-disabled={editor.locked || undefined}
          aria-label={t('components.native-chat.notes.saveNote', 'Save note')}
          title={`${t('components.native-chat.notes.save', 'Save')} (↵)`}
          onClick={() => editor.commit() && onClosed()}
        >
          <Check className="size-4" />
        </Button>
      </div>
    </div>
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
