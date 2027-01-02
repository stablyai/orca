import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { Check, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { matchHistoryShortcut } from '@/lib/keyboard/history-shortcut'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { placeNativeChatNoteBox } from './native-chat-media-note-bubble-place'
import { NATIVE_CHAT_NOTE_TEXT_MAX, type NativeChatMediaNote } from './native-chat-media-notes'
import { createNativeChatNoteTextHistory } from './native-chat-note-text-history'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { useNativeChatVideoNotes } from './video/use-native-chat-video-notes'

/** The note shows its length from here on. */
const NOTE_TEXT_WARN = NATIVE_CHAT_NOTE_TEXT_MAX - 200

type BubbleProps = {
  editor: NativeChatNotesEditor
  /** The picture can't be shown and its message says to discard the note, so an empty one can be. */
  stuck: boolean
  /** Where the picture is, and the window's size: the box moves with them. */
  view: { scale: number; offset: { x: number; y: number } } | null
  viewport: { width: number; height: number } | null
  /** Focus goes to the saved note's number, or to the media once the note is gone. */
  onClosed: (id?: string) => void
}

/** The open note, but never over a playing video or in a captured frame. */
export function NativeChatMediaOpenNote({
  video,
  ...bubble
}: BubbleProps & {
  /** Null for an image. */
  video: Pick<ReturnType<typeof useNativeChatVideoNotes>, 'capturing' | 'player'> | null
}): React.JSX.Element | null {
  const note = bubble.editor.pending ?? bubble.editor.editing
  if (!note || video?.capturing || video?.player.playing) {
    return null
  }
  return <NoteBubble key={note.id} note={note} {...bubble} />
}

/** Typed right beside its number. It lies over the viewport, not in it, so its keys
 *  and clicks never pan, zoom or pin. */
function NoteBubble({
  editor,
  note,
  stuck,
  view,
  viewport,
  onClosed
}: BubbleProps & { note: NativeChatMediaNote }): React.JSX.Element {
  const t = useTranslate()
  const adding = editor.pending?.id === note.id
  const bubble = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const [textHistory] = useState(createNativeChatNoteTextHistory)
  const { number } = note
  useLayoutEffect(() => {
    if (bubble.current) {
      placeNativeChatNoteBox(bubble.current, note)
    }
  }, [editor, note, view, viewport])
  useEffect(() => {
    const text = field.current
    if (text) {
      text.focus({ preventScroll: true })
      text.setSelectionRange(text.value.length, text.value.length)
    }
  }, [])
  const canSave = editor.draftText.trim() !== ''
  const save = (): void => {
    if (canSave && editor.commit()) {
      onClosed(note.id)
    }
  }
  // Undo brings the note back, with its words as they were typed.
  const discard = (): void => {
    if (adding) {
      editor.discardPending()
    } else {
      editor.remove(note.id)
    }
    onClosed()
  }
  // Always taken from Chromium, whose undo history reaches the message box. The note's typing goes
  // first, then the annotation's steps.
  const handleHistoryKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const direction = matchHistoryShortcut(event)
    if (!direction) {
      return
    }
    event.preventDefault()
    if (editor.locked || isImeCompositionKeyDown(event)) {
      return
    }
    const step = textHistory.step(direction, editor.draftText)
    if (step) {
      flushSync(() => editor.setDraftText(step.text))
      field.current?.setSelectionRange(step.caret, step.caret)
      return
    }
    if (direction === 'undo' && adding) {
      // Discarding would lose the undone words Redo can still bring back.
      if (!textHistory.canRedo()) {
        discard()
      }
      return
    }
    flushSync(() => editor[direction]())
    // The step can take the open note away.
    if (!field.current) {
      onClosed()
    }
  }
  const discardLabel = adding
    ? t('components.native-chat.notes.discardNew', 'Discard note {{number}}', { number })
    : t('components.native-chat.notes.removeNote', 'Remove note {{number}}', { number })
  const heading = adding
    ? t('components.native-chat.notes.newNote', 'New note')
    : t('components.native-chat.notes.noteNumber', 'Note {{number}}', { number })
  return (
    <div
      ref={bubble}
      data-native-chat-note-box=""
      role="group"
      aria-label={heading}
      className="absolute z-30 flex w-[260px] max-w-[calc(100%-1.5rem)] flex-wrap items-end justify-end gap-1.5 rounded-xl border border-media-paper-border bg-media-paper p-2 text-media-paper-foreground shadow-floating"
    >
      <textarea
        ref={field}
        dir="auto"
        rows={1}
        value={editor.draftText}
        // While Close makes the marked image from the notes, they can't change.
        readOnly={editor.locked}
        aria-label={heading}
        placeholder={t('components.native-chat.notes.placeholder', 'Add a note')}
        maxLength={NATIVE_CHAT_NOTE_TEXT_MAX}
        onChange={(event) => {
          const { value, selectionStart } = event.target
          const input = event.nativeEvent instanceof InputEvent ? event.nativeEvent : null
          const kind = input?.isComposing ? 'composition' : (input?.inputType ?? '')
          textHistory.record(editor.draftText, { text: value, caret: selectionStart, kind })
          editor.setDraftText(value)
        }}
        onCompositionEnd={textHistory.endRun}
        onKeyDown={(event) => {
          handleHistoryKey(event)
          if (
            event.key === 'Enter' &&
            !isImeCompositionKeyDown(event) &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey
          ) {
            event.preventDefault()
            save()
          }
        }}
        // As wide as its text, so the buttons sit beside one short line. A cut half line shows there
        // is more.
        className="scrollbar-sleek max-h-[min(8.5lh,var(--note-room))] min-h-[1lh] min-w-24 max-w-full flex-auto resize-none overflow-y-auto bg-transparent px-0.5 text-sm leading-5 wrap-anywhere outline-none field-sizing-content placeholder:text-media-paper-muted"
      />
      {/* Near the limit, how much room is left, so text that stops going in isn't a surprise. */}
      {editor.draftText.length >= NOTE_TEXT_WARN ? (
        <span className="mr-auto self-center text-xs text-media-paper-muted tabular-nums">
          {editor.draftText.length} / {NATIVE_CHAT_NOTE_TEXT_MAX}
        </span>
      ) : null}
      {adding && !canSave && !stuck ? null : (
        <Button
          type="button"
          variant="media-paper-ghost"
          size="icon-xs"
          aria-label={discardLabel}
          title={discardLabel}
          onClick={discard}
        >
          <Trash2 className="size-3.5" />
        </Button>
      )}
      <Button
        type="button"
        variant="media-note"
        size="icon-xs"
        disabled={!canSave}
        // Locked while Close makes the marked image: still focusable, so focus isn't dropped.
        aria-disabled={editor.locked || undefined}
        aria-label={t('components.native-chat.notes.saveNote', 'Save note')}
        title={`${t('components.native-chat.notes.save', 'Save')} (↵)`}
        onClick={save}
      >
        <Check className="size-3.5" />
      </Button>
    </div>
  )
}

/** A note's words beside its number while it is pointed at or focused. The number's own label says
 *  them, so this is for the eye only. */
export function NativeChatMediaReadNote({
  note
}: {
  note: NativeChatMediaNote
}): React.JSX.Element {
  const bubble = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = bubble.current
    if (box) {
      placeNativeChatNoteBox(box, note)
      const words = box.firstElementChild
      box.toggleAttribute('data-more', Boolean(words && words.scrollHeight > words.clientHeight))
    }
  })
  return (
    <div
      ref={bubble}
      aria-hidden
      className="group/read pointer-events-none absolute z-10 w-max max-w-[260px] rounded-xl border border-media-paper-border bg-media-paper p-2 text-media-paper-foreground shadow-floating"
    >
      <div
        dir="auto"
        // Fades where there is more; opening the note shows the rest.
        className="max-h-[min(8.5lh,var(--note-room))] overflow-hidden text-sm leading-5 whitespace-pre-wrap wrap-anywhere group-data-more/read:mask-[linear-gradient(#000_calc(100%-28px),transparent)]"
      >
        {note.text}
      </div>
    </div>
  )
}
