import type { FindFoldMode } from '#shared/locale-lowercase-index'
import {
  findDomTextSearchRanges,
  releaseDomTextSearchRanges,
  type DomTextSearchScope
} from '@/lib/text-search/dom-text-search-highlights'
import { nativeChatDockFade } from '../../appearance/native-chat-dock-fade'

// Share visibility rules between picking and revealing so a match deemed visible is never needlessly scrolled.

type Box = Pick<DOMRect, 'top' | 'bottom' | 'left' | 'right'>

type Clip = { element: Element; scrolls: boolean }

function within(rect: Box, box: Box): boolean {
  return (
    rect.top >= box.top &&
    rect.bottom <= box.bottom &&
    rect.left >= box.left &&
    rect.right <= box.right
  )
}

function overlaps(rect: Box, box: Box): boolean {
  return (
    rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top
  )
}

function outside(rect: Box, box: Box): boolean {
  return (
    rect.bottom < box.top || rect.top > box.bottom || rect.right < box.left || rect.left > box.right
  )
}

export type NativeChatFindGeometry = {
  /** The transcript's view between the match's pinned summary and the end fade. */
  view: (match: Range) => Box
  /** Fully inside the transcript's view and every scroll box around it, and not under the bar. */
  inView: (match: Range, bar: Box | null) => boolean
  /** Cut off by a box that cannot scroll (a folded prompt, a truncated label): never shown. */
  clippedAway: (match: Range) => boolean
  /** Scrolls the nested scroll boxes (code lines, tool output, thinking) to the match. */
  scrollIntoBoxes: (match: Range) => void
}

/** Layout reads for one pass over the matches; style lookups are cached for the pass. */
export function nativeChatFindGeometry(transcript: Element): NativeChatFindGeometry {
  const clipsByElement = new Map<Element, readonly Clip[]>()
  const clipsOf = (element: Element | null): readonly Clip[] => {
    if (!element || element === transcript || !transcript.contains(element)) {
      return []
    }
    const cached = clipsByElement.get(element)
    if (cached) {
      return cached
    }
    const style = getComputedStyle(element)
    const overflow = `${style.overflow} ${style.overflowX} ${style.overflowY}`
    const outer = clipsOf(element.parentElement)
    const scrolls = /auto|scroll/.test(overflow)
    // A box that clips but holds all its content cuts nothing off; skipping it saves a rect read per match.
    const cuts =
      scrolls ||
      (/hidden|clip/.test(overflow) &&
        (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth))
    const clips = cuts ? [{ element, scrolls }, ...outer] : outer
    clipsByElement.set(element, clips)
    return clips
  }
  const clipsOfMatch = (match: Range): readonly Clip[] =>
    clipsOf(match.startContainer.parentElement)
  let fade: number | undefined
  // Text under the transcript's end fade is dimmed, so a match there still needs scrolling into view.
  const view = (match: Range): Box => {
    const rect = transcript.getBoundingClientRect()
    fade ??= nativeChatDockFade(transcript)
    const run = match.startContainer.parentElement?.closest('[data-native-chat-sticky-run]')
    const header = run?.querySelector(':scope > [data-native-chat-sticky-header]')
    // A summary above a body hit can pin during this very scroll. Reserve its
    // height even before it pins, but leave rows preceding the summary alone.
    // Descendants also carry DOCUMENT_POSITION_CONTAINED_BY.
    const belowHeader =
      header &&
      header.compareDocumentPosition(match.startContainer) === Node.DOCUMENT_POSITION_FOLLOWING
    const top = belowHeader ? rect.top + header.getBoundingClientRect().height : rect.top
    return { top, bottom: rect.bottom - fade, left: rect.left, right: rect.right }
  }
  return {
    view,
    inView: (match, bar) => {
      const rect = match.getBoundingClientRect()
      return (
        within(rect, view(match)) &&
        !(bar && overlaps(rect, bar)) &&
        clipsOfMatch(match).every(
          (clip) => !clip.scrolls || within(rect, clip.element.getBoundingClientRect())
        )
      )
    },
    clippedAway: (match) => {
      const fixed = clipsOfMatch(match).filter((clip) => !clip.scrolls)
      if (fixed.length === 0) {
        return false
      }
      const rect = match.getBoundingClientRect()
      return fixed.some((clip) => outside(rect, clip.element.getBoundingClientRect()))
    },
    scrollIntoBoxes: (match) => {
      for (const clip of clipsOfMatch(match)) {
        if (!clip.scrolls) {
          continue
        }
        const rect = match.getBoundingClientRect()
        const box = clip.element.getBoundingClientRect()
        if (rect.left < box.left || rect.right > box.right) {
          clip.element.scrollLeft += (rect.left + rect.right) / 2 - (box.left + box.right) / 2
        }
        if (rect.top < box.top || rect.bottom > box.bottom) {
          clip.element.scrollTop += (rect.top + rect.bottom) / 2 - (box.top + box.bottom) / 2
        }
      }
    }
  }
}

/** How far to scroll the transcript so a match sits mid-view, below the bar when the bar is over it. */
export function nativeChatFindScrollDelta(range: Range, view: Box, bar: Box | null): number {
  const match = range.getBoundingClientRect()
  const underBar = bar !== null && match.left < bar.right && match.right > bar.left
  const top = underBar ? Math.max(view.top, bar.bottom) : view.top
  const delta = (match.top + match.bottom) / 2 - (top + view.bottom) / 2
  // A pinned summary stays put as the transcript scrolls. Aim at its normal
  // position, accounting for standalone rows that can precede it in the run.
  const header = range.startContainer.parentElement?.closest('[data-native-chat-sticky-header]')
  if (!header?.parentElement) {
    return delta
  }
  const previous = header.previousElementSibling
  const naturalTop = previous
    ? previous.getBoundingClientRect().bottom +
      Number.parseFloat(getComputedStyle(previous).marginBottom)
    : header.parentElement.getBoundingClientRect().top
  return delta + naturalTop - header.getBoundingClientRect().top
}

/** Row chrome, not transcript (timestamps, copy): marked, so find counts only message text. */
const SKIPPED_TEXT_SELECTOR = '.sr-only, [hidden], [data-native-chat-find-skip]'
/** A streamed reply's text node while its words fade in: each new word is its own element. */
export const WORD_GROUP_SELECTOR = '[data-word-group]'

export function visibleTextScope(
  reuse: Range[],
  foldSearchVariants: FindFoldMode
): DomTextSearchScope {
  const rejected = new Map<HTMLElement, boolean>()
  return {
    rejectElement: (element) => {
      let reject = rejected.get(element)
      if (reject === undefined) {
        reject =
          element.closest(SKIPPED_TEXT_SELECTOR) !== null ||
          (typeof element.checkVisibility === 'function' &&
            !element.checkVisibility({ visibilityProperty: true }))
        rejected.set(element, reject)
      }
      return reject
    },
    // A single run can contain highlighted code spans, fading words or detected file links.
    joinedTextSelector: `code, ${WORD_GROUP_SELECTOR}, [data-native-chat-file-text]`,
    matchOptions: { foldSearchVariants },
    reuse
  }
}

/** Whether Find counts a match inside this element, by the same rules as its own search. */
export function showsNativeChatFindHit(
  element: HTMLElement,
  { query, foldMode }: { query: string; foldMode: FindFoldMode }
): boolean {
  const hits = findDomTextSearchRanges(element, query, visibleTextScope([], foldMode))
  const geometry = nativeChatFindGeometry(element.closest('[data-native-chat-scroll]') ?? element)
  const shows = hits.some((hit) => !geometry.clippedAway(hit))
  releaseDomTextSearchRanges(hits)
  return shows
}
