// The draft keeps each picked bot as the token the host reads; the native plain-text field shows it
// as `@Name` and edits it as one unit, as the desktop's pill does. The page's field draws the token
// as a pill itself, so there the field edits the draft as it is.
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type GroupMentionMembers,
  removedGroupMentionSpaces
} from '../../../../../../src/shared/bots/groups/bot-group-mention-spaces'
import { findMobileMarkdownCodeBlocks } from '../../../../components/markdown/parsing/blank-mobile-markdown'
import {
  botMentionLabel,
  botMentionsAt
} from '../../../../../../src/shared/bots/turns/bot-mention-context'
import {
  queuedEditOffsetForKeptImages,
  queuedEditTextForKeptImages
} from '../../../../../../src/shared/native-chat/input/queued-messages/queued-message-edit'
import {
  readMobileDictationAnchor,
  type MobileDictationAnchor,
  type MobileSelectionEvent
} from '../../../../dictation/mobile-dictation-text-insertion'
import { FIELD_SHOWS_TOKENS } from './mobile-native-chat-field-shows-tokens'

type Span = { start: number; end: number; shownStart: number; shownEnd: number }

export type BotMentionDisplay = { text: string; spans: readonly Span[] }

export function botMentionDisplay(source: string): BotMentionDisplay {
  if (FIELD_SHOWS_TOKENS) {
    return { text: source, spans: [] }
  }
  const spans: Span[] = []
  let text = ''
  let at = 0
  for (const mention of botMentionsAt(source)) {
    text += source.slice(at, mention.start)
    const shown = botMentionLabel(mention)
    spans.push({
      start: mention.start,
      end: mention.end,
      shownStart: text.length,
      shownEnd: text.length + shown.length
    })
    text += shown
    at = mention.end
  }
  return { text: text + source.slice(at), spans }
}

/** A field offset in the draft; one inside a token lands after it, or before it for the start of a
 *  selection, which so takes the whole token. */
export function draftOffset(display: BotMentionDisplay, shown: number, before = false): number {
  let delta = 0
  for (const span of display.spans) {
    if (shown <= span.shownStart) {
      break
    }
    if (shown < span.shownEnd) {
      return before ? span.start : span.end
    }
    delta = span.end - span.shownEnd
  }
  return shown + delta
}

/** A draft offset in the field; one inside a token lands after it. */
export function shownOffset(display: BotMentionDisplay, offset: number): number {
  let delta = 0
  for (const span of display.spans) {
    if (offset <= span.start) {
      break
    }
    if (offset < span.end) {
      return span.shownEnd
    }
    delta = span.shownEnd - span.end
  }
  return offset + delta
}

type Selection = { start: number; end: number }

type DraftImages = readonly { id: string }[]
const NO_IMAGES: DraftImages = []

/** The field's side of `value`: what it shows, its caret, and its edits and selection in the
 *  draft's terms. */
export function useBotMentionField(
  value: string,
  attached?: { draft: string | null | undefined; images: DraftImages },
  room?: GroupMentionMembers
) {
  const images = attached?.images ?? NO_IMAGES
  const draft = attached?.draft ?? null
  const [removed, setRemoved] = useState<{
    before: string
    draft: string
    field: BotMentionDisplay
    restored?: boolean
    edited?: string
  } | null>(null)
  const last = room && (removed?.draft === value || removed?.edited === value) ? removed : null
  if (removed && !last) {
    setRemoved(null)
  }
  const display = useMemo(
    () => (last?.restored ? last.field : botMentionDisplay(value)),
    [last, value]
  )
  // Null until the field reports a selection.
  const [selected, setSelected] = useState<Selection | null>(null)
  // Drives the caret only right after an insert; a permanently controlled `selection` breaks
  // manual caret placement in React Native.
  const [pending, setPending] = useState<Selection | null>(null)
  // The field's last selection in the draft, which says where its next edit is.
  const selection = useRef<Selection>({ start: value.length, end: value.length })
  const select = useCallback((next: Selection) => {
    setSelected(next)
    setPending(next)
    selection.current = next
  }, [])
  const place = useCallback((at: number) => select({ start: at, end: at }), [select])
  // A removed image takes its `[Image #N]` out of the draft; the selection stays on its words.
  const drawn = useRef({ value, images, draft })
  useLayoutEffect(() => {
    const before = drawn.current
    drawn.current = { value, images, draft }
    if (
      !selected ||
      draft !== before.draft ||
      value === before.value ||
      images.length >= before.images.length
    ) {
      return
    }
    const from = before.images.map(({ id }) => id)
    const to = images.map(({ id }) => id)
    if (queuedEditTextForKeptImages(before.value, from, to) === value) {
      const moved = (at: number) => queuedEditOffsetForKeptImages(before.value, at, from, to)
      select({ start: moved(selected.start), end: moved(selected.end) })
    }
  }, [value, images, draft, selected, select])
  return {
    display,
    cursor: selected?.end ?? 0,
    place,
    edit: (shown: string) => {
      // Android can undo just the space correction. Keep the restored tab out of the sent draft.
      if (last?.field.text === shown) {
        if (!last.restored) {
          setRemoved({ ...last, restored: true, edited: undefined })
        }
        return { draft: last.draft, caret: null }
      }
      const edit =
        last?.restored && shown === last.before
          ? { draft: shown, caret: null, field: undefined }
          : draftAfterFieldEdit(value, display, shown, selection.current, room)
      if (edit.field) {
        setRemoved({ before: value, draft: edit.draft, field: edit.field })
      } else if (last) {
        // Android may undo a later insertion and this correction together.
        setRemoved(
          edit.draft && edit.draft !== last.before
            ? { ...last, edited: edit.draft, restored: false }
            : null
        )
      }
      return edit
    },
    pendingSelection: pending && {
      start: shownOffset(display, pending.start),
      end: shownOffset(display, pending.end)
    },
    onSelectionChange: (shown: Selection): void => {
      // Not widened over a token: the edit that follows is read against the text as shown.
      const next = {
        start: draftOffset(display, shown.start),
        end: draftOffset(display, shown.end)
      }
      selection.current = next
      setSelected((held) => (held?.start === next.start && held.end === next.end ? held : next))
      setPending(null)
    },
    resetCursor: () => setSelected(null),
    /** The field's selection as a place in the draft, for dictation. */
    anchor: (event: MobileSelectionEvent): MobileDictationAnchor =>
      draftAnchor(display, value, readMobileDictationAnchor(event, display.text))
  }
}

// A selection into a token takes the whole token, as typing over it would; another text's selection
// stays as it is, and dictation then lands at the draft's end.
function draftAnchor(
  display: BotMentionDisplay,
  source: string,
  anchor: MobileDictationAnchor
): MobileDictationAnchor {
  return anchor.text === display.text
    ? { ...draftSelection(display, anchor), text: source }
    : anchor
}

function draftSelection(display: BotMentionDisplay, { start, end }: Selection): Selection {
  return { start: draftOffset(display, start, start !== end), end: draftOffset(display, end) }
}

/** Dictation's draft halves as the field shows them. */
export function shownDictationPreview<Preview extends { before: string; after: string }>(
  preview: Preview | null
): Preview | null {
  return (
    preview && {
      ...preview,
      before: botMentionDisplay(preview.before).text,
      after: botMentionDisplay(preview.after).text
    }
  )
}

/** The draft after the field's text became `shown`, from the selection it had (draft offsets);
 *  `caret` is set when the field's own caret would be wrong, as the draft shows other than typed. */
export function draftAfterFieldEdit(
  source: string,
  display: BotMentionDisplay,
  shown: string,
  selection: Selection,
  room?: GroupMentionMembers
): { draft: string; caret: number | null; field?: BotMentionDisplay } {
  if (room && shown === display.text) {
    return { draft: source, caret: null }
  }
  // Keep the real separator in the native field so Cut, Paste and Undo retain the recipient.
  const checkTab = room && !FIELD_SHOWS_TOKENS && source.includes('\t') && source.includes('@')
  if (display.spans.length === 0 && !checkTab) {
    return { draft: shown, caret: null }
  }
  const edit = draftAfterShownEdit(source, display, shown, {
    start: shownOffset(display, selection.start),
    end: shownOffset(display, selection.end)
  })
  const change = checkTab
    ? removedGroupMentionSpaces(source, edit.draft, edit.caret, findMobileMarkdownCodeBlocks, room)
    : null
  if (change) {
    let draft = ''
    let at = 0
    const spans = change.spaces.map(({ from, to }) => {
      draft += edit.draft.slice(at, from)
      const start = draft.length
      draft += ' '
      at = to
      return { start, end: start + 1, shownStart: from, shownEnd: to }
    })
    return {
      draft: draft + edit.draft.slice(at),
      caret: edit.caret + change.caretOffset,
      field: edit.draft === shown ? { text: shown, spans } : undefined
    }
  }
  return display.spans.length === 0 || botMentionDisplay(edit.draft).text === shown
    ? { draft: edit.draft, caret: null }
    : edit
}

/** Which part of `prev` became which part of `next`: what the selection says when the texts agree
 *  with it (typing, a backspace, a forward delete), else the shortest difference. */
function editedRange(prev: string, next: string, { start, end }: Selection) {
  const grew = next.length - prev.length
  const tail = (to: number) => next.length - (prev.length - to)
  const fits = ([from, to]: readonly [number, number]) =>
    from >= 0 &&
    from <= to &&
    to <= prev.length &&
    tail(to) >= from &&
    prev.slice(0, from) === next.slice(0, from) &&
    prev.slice(to) === next.slice(tail(to))
  const said: (readonly [number, number])[] =
    start !== end
      ? [[start, end]]
      : grew > 0
        ? [[start, start]]
        : [
            [start + grew, start],
            [start, start - grew]
          ]
  const found = said.find(fits)
  if (found) {
    return { from: found[0], to: found[1] }
  }
  const shortest = Math.min(prev.length, next.length)
  let from = 0
  while (from < shortest && prev[from] === next[from]) {
    from += 1
  }
  let same = 0
  while (same < shortest - from && prev[prev.length - 1 - same] === next[next.length - 1 - same]) {
    same += 1
  }
  return { from, to: prev.length - same }
}

/** The draft after the field's text went from `display.text` to `next`: typing inside a token goes
 *  after it, and an edit over any of it removes it whole. */
export function draftAfterShownEdit(
  source: string,
  display: BotMentionDisplay,
  next: string,
  selection: Selection
): { draft: string; caret: number } {
  const prev = display.text
  let { from, to } = editedRange(prev, next, selection)
  const inserted = next.slice(from, next.length - (prev.length - to))
  let restoreTab = false
  for (const span of display.spans) {
    // Android can restore a name at one orphan tab while the other paragraphs still need spaces.
    if (
      span.shownEnd === to + 1 &&
      prev[to] === '\t' &&
      /\S/u.test(next.charAt(from + inserted.length - 1))
    ) {
      restoreTab = true
      to = span.shownEnd
      continue
    }
    if (from === to) {
      if (span.shownStart < from && from < span.shownEnd) {
        from = to = span.shownEnd
      }
    } else if (span.shownStart < to && span.shownEnd > from) {
      from = Math.min(from, span.shownStart)
      to = Math.max(to, span.shownEnd)
    }
  }
  const head = source.slice(0, draftOffset(display, from)) + inserted
  return {
    draft: head + (restoreTab ? '\t' : '') + source.slice(draftOffset(display, to)),
    caret: head.length
  }
}
