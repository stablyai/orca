import type { EditorLineEnding } from '../../../../../../shared/editor/saving/editor-end-of-line'
import type { DiffContent, FileContent } from '../../loading/editor-panel-content-types'
import { LONE_LINE_BREAK_RE, toModelLineEnding } from './monaco-content-sync'

const TRAILING_WHITESPACE_CHAR_RE = /\s/

// Regex whitespace matches trimEnd’s character set; count it without allocating a trimmed copy.
function getTrimEndLength(value: string): number {
  let end = value.length
  while (end > 0 && TRAILING_WHITESPACE_CHAR_RE.test(value[end - 1])) {
    end -= 1
  }
  return end
}

/** Compare exactly except Markdown trailing whitespace; length checks and native prefix comparison avoid per-keystroke normalized document copies. */
function isEditorContentUnchanged(
  content: string,
  original: string,
  ignoreTrailingWhitespace: boolean
): boolean {
  if (!ignoreTrailingWhitespace) {
    return content === original
  }
  const originalEnd = getTrimEndLength(original)
  if (getTrimEndLength(content) !== originalEnd) {
    return false
  }
  return content.startsWith(
    originalEnd === original.length ? original : original.slice(0, originalEnd)
  )
}

/** The loaded record a tab's dirty state compares against: a file read, or a diff's modified side. */
type EditorContentBaseline = FileContent | DiffContent

function getBaselineText(baseline: EditorContentBaseline): string {
  if (baseline.cleanKeepComparison !== undefined) {
    return baseline.cleanKeepComparison
  }
  if ('kind' in baseline) {
    return baseline.kind === 'text' ? (baseline.keptDiskText ?? baseline.modifiedContent) : ''
  }
  return baseline.content
}

/** A count of one break kind in text[0, end), resumed where it stopped so a record scans once. */
type BreakTally = { count: number; from: number; done: boolean }

type BaselineRegion = {
  end: number
  pairs: BreakTally
  lone: BreakTally
  /** Whether text[0, end) holds a CR; checked once, only for a same-length edit. */
  hasCr?: boolean
}

type BaselineInModelEnding = {
  full: BaselineRegion
  /** Up to the trailing whitespace Markdown ignores; set up on first use. */
  trimmed?: BaselineRegion
  /** The baseline as a model with each ending holds it. */
  byEnding: Partial<Record<EditorLineEnding, string>>
}

// Records are immutable (a reload or save makes a new one), so each keeps its entry until it is dropped.
const baselinesInModelEnding = new WeakMap<EditorContentBaseline, BaselineInModelEnding>()

function newRegion(end: number): BaselineRegion {
  return {
    end,
    pairs: { count: 0, from: 0, done: false },
    lone: { count: 0, from: 0, done: false }
  }
}

/** Counts breaks until there are more than `limit` or none are left; true when there are more. */
function tallyExceeds(
  text: string,
  end: number,
  tally: BreakTally,
  lone: boolean,
  limit: number
): boolean {
  while (!tally.done && tally.count <= limit) {
    let at: number
    if (lone) {
      // Each lone CR or LF becomes a CRLF in a CRLF model, adding one character.
      LONE_LINE_BREAK_RE.lastIndex = tally.from
      at = LONE_LINE_BREAK_RE.exec(text)?.index ?? -1
    } else {
      at = text.indexOf('\r\n', tally.from)
    }
    if (at === -1 || at >= end) {
      tally.done = true
    } else {
      tally.count += 1
      tally.from = at + (lone ? 1 : 2)
    }
  }
  return tally.count > limit
}

/**
 * The one model ending whose copy of the baseline is `length` long, if any. An LF model is shorter
 * by one per CRLF pair and a CRLF model longer by one per lone CR or LF, so a length off by `d`
 * needs exactly `d` of those breaks. Counting stops past `d`, so typing in a uniform file costs
 * almost nothing, and the editor text, which Monaco hands over unflattened, is never read.
 */
function endingForLength(
  original: string,
  region: BaselineRegion,
  length: number
): EditorLineEnding | null {
  const delta = length - region.end
  if (delta < 0) {
    return tallyExceeds(original, region.end, region.pairs, false, -delta) ||
      region.pairs.count !== -delta
      ? null
      : '\n'
  }
  if (delta > 0) {
    return tallyExceeds(original, region.end, region.lone, true, delta) ||
      region.lone.count !== delta
      ? null
      : '\r\n'
  }
  // Same length: an LF model rewrites each lone CR to LF in place, so a baseline with lone CRs
  // and no CRLF pairs can still match. A CRLF model would need zero lone breaks: nothing to rewrite.
  if (tallyExceeds(original, region.end, region.pairs, false, 0)) {
    return null
  }
  if (region.hasCr === undefined) {
    // The tally just proved no CRLF pair sits in the region, so any CR in it is a lone one.
    const cr = original.indexOf('\r')
    region.hasCr = cr !== -1 && cr < region.end
  }
  return region.hasCr ? '\n' : null
}

/** The baseline in the ending the editor text could be held in, or null when none can match. */
function getBaselineInModelEnding(
  baseline: EditorContentBaseline,
  original: string,
  content: string,
  ignoreTrailingWhitespace: boolean
): string | null {
  let cached = baselinesInModelEnding.get(baseline)
  if (!cached) {
    cached = { full: newRegion(original.length), byEnding: {} }
    baselinesInModelEnding.set(baseline, cached)
  }
  const eol = ignoreTrailingWhitespace
    ? endingForLength(
        original,
        (cached.trimmed ??= newRegion(getTrimEndLength(original))),
        getTrimEndLength(content)
      )
    : endingForLength(original, cached.full, content.length)
  if (!eol) {
    return null
  }
  return (cached.byEnding[eol] ??= toModelLineEnding(original, eol))
}

/**
 * Whether editor text is back at its loaded baseline. Monaco holds a file with one line ending
 * throughout, whatever mix (lone CRs included) the file has on disk, so the baseline also matches as
 * the model holds it.
 */
export function isEditorContentAtBaseline(
  content: string,
  baseline: EditorContentBaseline | undefined,
  ignoreTrailingWhitespace: boolean
): boolean {
  if (baseline?.keepReadFailed) {
    return false
  }
  const original = baseline ? getBaselineText(baseline) : ''
  if (isEditorContentUnchanged(content, original, ignoreTrailingWhitespace)) {
    return true
  }
  const rewritten = baseline
    ? getBaselineInModelEnding(baseline, original, content, ignoreTrailingWhitespace)
    : null
  return (
    rewritten !== null && isEditorContentUnchanged(content, rewritten, ignoreTrailingWhitespace)
  )
}
