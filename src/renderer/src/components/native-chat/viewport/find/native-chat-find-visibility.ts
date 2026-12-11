import type { DomTextSearchScope } from '@/lib/text-search/dom-text-search-highlights'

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
  return {
    inView: (match, bar) => {
      if (isInsideUntilFound(match.startContainer)) {
        return false
      }
      const rect = match.getBoundingClientRect()
      return (
        within(rect, transcript.getBoundingClientRect()) &&
        !(bar && overlaps(rect, bar)) &&
        clipsOfMatch(match).every(
          (clip) => !clip.scrolls || within(rect, clip.element.getBoundingClientRect())
        )
      )
    },
    clippedAway: (match) => {
      if (isInsideUntilFound(match.startContainer)) {
        return false
      }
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
export function nativeChatFindScrollDelta(match: Box, view: Box, bar: Box | null): number {
  const underBar = bar !== null && match.left < bar.right && match.right > bar.left
  const top = underBar ? Math.max(view.top, bar.bottom) : view.top
  return (match.top + match.bottom) / 2 - (top + view.bottom) / 2
}

/** Row chrome, not transcript (timestamps, copy): marked, so find counts only message text. */
const SKIPPED_TEXT_SELECTOR =
  '.sr-only, [hidden]:not([hidden="until-found"]), [data-native-chat-find-skip]'
/** Collapsible regions kept searchable until matched (e.g. collapsed bot-group thread branches). */
export const UNTIL_FOUND_SELECTOR = '[hidden="until-found"]'
/** A streamed reply's text node while its words fade in: each new word is its own element. */
export const WORD_GROUP_SELECTOR = '[data-word-group]'

export function isInsideUntilFound(node: Node | null): boolean {
  const element = node instanceof Element ? node : (node?.parentElement ?? null)
  return element?.closest(UNTIL_FOUND_SELECTOR) !== null
}

/** First match currently visible in `scroller`, or the first match at/below the top edge. */
export function firstVisibleNativeChatFindMatch(
  matches: readonly Range[],
  scroller: Element | null,
  bar: DOMRectReadOnly | null
): { index: number; inView: boolean } {
  if (matches.length === 0) {
    return { index: -1, inView: false }
  }
  if (!scroller) {
    return { index: 0, inView: false }
  }
  const geometry = nativeChatFindGeometry(scroller)
  const viewTop = scroller.getBoundingClientRect().top
  let below = -1
  for (const [index, match] of matches.entries()) {
    if (isInsideUntilFound(match.startContainer)) {
      if (below === -1) {
        below = index
      }
      continue
    }
    const rect = match.getBoundingClientRect()
    if (rect.bottom < viewTop) {
      continue
    }
    if (geometry.inView(match, bar)) {
      return { index, inView: true }
    }
    if (below === -1 && rect.top >= viewTop) {
      below = index
    }
  }
  return { index: below === -1 ? matches.length - 1 : below, inView: false }
}

/** Dispatches `beforematch` on every collapsed `hidden="until-found"` ancestor of `match`. */
export function revealUntilFoundAncestors(match: Range, boundary: Element | null): boolean {
  const regions: HTMLElement[] = []
  let current: Element | null =
    match.startContainer instanceof Element
      ? match.startContainer
      : match.startContainer.parentElement
  while (current && current !== boundary) {
    if (current instanceof HTMLElement && current.getAttribute('hidden') === 'until-found') {
      regions.push(current)
    }
    current = current.parentElement
  }
  for (const region of regions) {
    region.dispatchEvent(new Event('beforematch'))
  }
  return regions.length > 0
}

function isHiddenInsideUntilFound(element: HTMLElement): boolean {
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    if (current.getAttribute('hidden') === 'until-found') {
      return false
    }
    const style = getComputedStyle(current)
    if (style.display === 'none' || style.visibility === 'hidden') {
      return true
    }
  }
  return false
}

export function visibleTextScope(reuse: Range[], foldSearchVariants: boolean): DomTextSearchScope {
  const rejected = new Map<HTMLElement, boolean>()
  return {
    rejectElement: (element) => {
      let reject = rejected.get(element)
      if (reject === undefined) {
        if (element.closest(SKIPPED_TEXT_SELECTOR) !== null) {
          reject = true
        } else if (element.closest(UNTIL_FOUND_SELECTOR) !== null) {
          reject = isHiddenInsideUntilFound(element)
        } else {
          reject =
            typeof element.checkVisibility === 'function' &&
            !element.checkVisibility({ visibilityProperty: true })
        }
        rejected.set(element, reject)
      }
      return reject
    },
    // Highlighted code and fading reply words split text into spans; match across them.
    joinedTextSelector: `code, ${WORD_GROUP_SELECTOR}`,
    matchOptions: { foldSearchVariants },
    reuse
  }
}
