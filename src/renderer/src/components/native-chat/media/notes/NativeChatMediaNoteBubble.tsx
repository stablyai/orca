import { useEffect, useLayoutEffect, useRef } from 'react'
import { Check, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  nativeChatNoteBubblePlace,
  type NativeChatMediaView
} from './native-chat-media-note-bubble-place'
import { nativeChatMediaViewerFit } from './native-chat-media-viewer-insets'
import { NATIVE_CHAT_NOTE_TEXT_MAX, type NativeChatMediaNote } from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { useNativeChatVideoNotes } from './video/use-native-chat-video-notes'

/** The open note's words, focused again when its row in the list is clicked. */
export const NATIVE_CHAT_OPEN_NOTE_ID = 'native-chat-open-note'

/** The note shows its length from here on. */
const NOTE_TEXT_WARN = NATIVE_CHAT_NOTE_TEXT_MAX - 200

type BubbleProps = {
  editor: NativeChatNotesEditor
  note: NativeChatMediaNote
  view: NativeChatMediaView | null
  viewport: { width: number; height: number }
  /** How much of the bottom the toolbar covers. */
  toolbar: number
  /** Focus goes back to the media once the note closes. */
  onClosed: () => void
}

/** The open note, but never over a playing video or in a captured frame. */
export function NativeChatMediaOpenNote({
  editor,
  viewport,
  video,
  pictureBottom,
  ...bubble
}: Pick<BubbleProps, 'editor' | 'view' | 'onClosed'> & {
  viewport: BubbleProps['viewport'] | null
  /** Null for an image. */
  video: Pick<ReturnType<typeof useNativeChatVideoNotes>, 'capturing' | 'player'> | null
  /** An image's bottom edge, which its toolbar follows. */
  pictureBottom: number | null
}): React.JSX.Element | null {
  const note = editor.pending ?? editor.editing
  if (!note || !viewport || video?.capturing || video?.player.playing) {
    return null
  }
  const { bottom } = nativeChatMediaViewerFit(video !== null).insets
  const toolbar =
    pictureBottom === null ? bottom : Math.max(bottom, viewport.height - pictureBottom - 16)
  return <NoteBubble key={note.id} {...{ editor, note, viewport, toolbar }} {...bubble} />
}

/** Typed right beside its number. It lies over the viewport, not in it, so its keys
 *  and clicks never pan, zoom or pin. */
function NoteBubble({
  editor,
  note,
  view,
  viewport,
  toolbar,
  onClosed
}: BubbleProps): React.JSX.Element {
  const t = useTranslate()
  const adding = editor.pending?.id === note.id
  const bubble = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  // Placed once its text has sized it, straight on the element, so typing renders nothing twice.
  useLayoutEffect(() => {
    const box = bubble.current
    if (!box) {
      return
    }
    const place = nativeChatNoteBubblePlace({
      mark: note.mark,
      view,
      viewport,
      bubble: { width: box.offsetWidth, height: box.offsetHeight },
      toolbar
    })
    box.style.left = `${place.left}px`
    box.style.top = `${place.top}px`
  })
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
      onClosed()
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
  const { number } = note
  const discardLabel = adding
    ? t('components.native-chat.notes.discardNew', 'Discard note {{number}}', { number })
    : t('components.native-chat.notes.removeNote', 'Remove note {{number}}', { number })
  const heading = adding
    ? t('components.native-chat.notes.newNote', 'New note')
    : t('components.native-chat.notes.noteNumber', 'Note {{number}}', { number })
  return (
    <div
      ref={bubble}
      role="group"
      aria-label={heading}
      className="absolute z-30 flex w-[260px] max-w-[calc(100%-1.5rem)] flex-wrap items-end justify-end gap-1.5 rounded-xl border border-media-paper-border bg-media-paper p-2 text-media-paper-foreground shadow-floating"
    >
      <textarea
        ref={field}
        id={NATIVE_CHAT_OPEN_NOTE_ID}
        dir="auto"
        rows={1}
        value={editor.draftText}
        // While Close makes the marked image from the notes, they can't change.
        readOnly={editor.locked}
        aria-label={heading}
        placeholder={t('components.native-chat.notes.placeholder', 'Add a note')}
        maxLength={NATIVE_CHAT_NOTE_TEXT_MAX}
        onChange={(event) => editor.setDraftText(event.target.value)}
        onKeyDown={(event) => {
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
        // is more; a low window leaves less, after its bars and this box's own edges and buttons.
        style={{ maxHeight: `min(8.5lh, ${Math.max(20, viewport.height - toolbar - 100)}px)` }}
        className="scrollbar-sleek min-h-[1lh] min-w-24 max-w-full flex-auto resize-none overflow-y-auto bg-transparent px-0.5 text-sm leading-5 wrap-anywhere outline-none field-sizing-content placeholder:text-media-paper-muted"
      />
      {/* Near the limit, how much room is left, so text that stops going in isn't a surprise. */}
      {editor.draftText.length >= NOTE_TEXT_WARN ? (
        <span className="mr-auto self-center text-xs text-media-paper-muted tabular-nums">
          {editor.draftText.length} / {NATIVE_CHAT_NOTE_TEXT_MAX}
        </span>
      ) : null}
      {adding && !canSave ? null : (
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
