import {
  completedWorkspaceEmojiShortcodeAt,
  replaceWorkspaceEmojiShortcodes,
  type WorkspaceEmojiReplacement,
  type WorkspaceEmojiShortcodeRange
} from './workspace-emoji-shortcodes'
import {
  isWorkspaceEmojiShortcodeDatasetLoaded,
  loadWorkspaceEmojiShortcodeDataset
} from './workspace-emoji-shortcode-dataset'

const SAVE_WAIT_MS = 3_000

/** Resolves when the dataset lands, its load fails, or a stalled load has held a save long enough. */
export async function waitForWorkspaceEmojiShortcodes(): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SAVE_WAIT_MS)
  })
  await Promise.race([loadWorkspaceEmojiShortcodeDataset(), stalled])
  clearTimeout(timer)
}

/**
 * One name field's shortcodes finished while the dataset was loading. Any other shortcode in the
 * name is literal text, so each is tracked by position and forgotten once an edit touches it.
 * A position only says which text the user typed; whether it is a shortcode is read from the name.
 */
export class PendingWorkspaceEmojiShortcodes {
  private text = ''
  private ranges: readonly WorkspaceEmojiShortcodeRange[] = []

  /** Records a user edit; the selection it leaves tells apart edits that repeat the text beside them. */
  edit(next: string, caret: number | null = null, selectionEnd: number | null = caret): void {
    if (this.ranges.length > 0) {
      const changed = changedSpan(this.text, next, caret, selectionEnd)
      const shift = next.length - this.text.length
      this.ranges = this.ranges.flatMap(({ start, end }) => {
        if (end <= changed.start) {
          return [{ start, end }]
        }
        return start >= changed.end ? [{ start: start + shift, end: end + shift }] : []
      })
    }
    this.text = next
    if (isWorkspaceEmojiShortcodeDatasetLoaded()) {
      return
    }
    const typed = completedWorkspaceEmojiShortcodeAt(next, caret)
    if (typed) {
      this.ranges = [...this.ranges.filter(({ start }) => start !== typed.start), typed].sort(
        (left, right) => left.start - right.start
      )
    }
  }

  /** Accepts the field's current text; text no edit produced came from elsewhere and is literal. */
  follow(text: string): void {
    if (text === this.text) {
      return
    }
    this.ranges = this.rangesWithin(text)
    this.text = text
  }

  /** A tracker for a field prefilled with this one's trimmed text. */
  carryTo(text: string): PendingWorkspaceEmojiShortcodes {
    const carried = new PendingWorkspaceEmojiShortcodes()
    carried.ranges = this.rangesWithin(text)
    carried.text = text
    return carried
  }

  /** True while saving `text` would keep a shortcode only because the dataset is still loading. */
  isAwaited(text: string): boolean {
    return !isWorkspaceEmojiShortcodeDatasetLoaded() && this.rangesWithin(text).length > 0
  }

  complete(text: string, caret: number | null = null): WorkspaceEmojiReplacement | null {
    return replaceWorkspaceEmojiShortcodes(text, this.rangesWithin(text), caret)
  }

  /** The name to save: waits for a shortcode the user typed, unless its emoji would pass `maxLength`. */
  async resolve(text: string, maxLength = Infinity): Promise<string> {
    // The field may complete itself during the wait, which moves this tracker on to its new text.
    const ranges = this.rangesWithin(text)
    await waitForWorkspaceEmojiShortcodes()
    const completed = replaceWorkspaceEmojiShortcodes(text, ranges)
    return completed && completed.value.length <= maxLength ? completed.value : text
  }

  /** The tracked shortcodes that are still whole and separate words in `text`. */
  private rangesWithin(text: string): readonly WorkspaceEmojiShortcodeRange[] {
    if (text !== this.text && text !== this.text.trim()) {
      return []
    }
    const trimmed = text === this.text ? 0 : this.text.length - this.text.trimStart().length
    return this.ranges
      .map(({ start, end }) => ({ start: start - trimmed, end: end - trimmed }))
      .filter(({ start, end }) => completedWorkspaceEmojiShortcodeAt(text, end)?.start === start)
  }
}

/** The part of `previous` an edit may have replaced. */
function changedSpan(
  previous: string,
  next: string,
  caret: number | null,
  selectionEnd: number | null
): WorkspaceEmojiShortcodeRange {
  // An edit leaves the caret after its text, or selects the text that an undo brought back.
  if (caret !== null && selectionEnd !== null && previous.endsWith(next.slice(selectionEnd))) {
    const end = previous.length - (next.length - selectionEnd)
    return { start: commonPrefixLength(previous, next, Math.min(caret, end)), end }
  }
  // Beside repeated text the edit fits several places, so cover them all.
  const limit = Math.min(previous.length, next.length)
  const prefix = commonPrefixLength(previous, next, limit)
  const suffix = commonSuffixLength(previous, next, limit)
  return {
    start: Math.min(prefix, limit - suffix),
    end: previous.length - Math.min(suffix, limit - prefix)
  }
}

function commonPrefixLength(left: string, right: string, limit: number): number {
  let length = 0
  while (length < limit && left[length] === right[length]) {
    length++
  }
  return length
}

function commonSuffixLength(left: string, right: string, limit: number): number {
  let length = 0
  while (length < limit && left.at(-1 - length) === right.at(-1 - length)) {
    length++
  }
  return length
}
