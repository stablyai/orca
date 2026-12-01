import type { NativeChatFindPosition } from '../../../../../../shared/native-chat/find/native-chat-session-find'

const FIND_ENTRY_ATTRIBUTE = 'data-native-chat-find-entry'
const FIND_TEXT_SELECTOR = '[data-native-chat-find-text]'
const FIND_MATH_SELECTOR = '[data-math-source]'
const FIND_STREAMING_SELECTOR = '[data-native-chat-find-streaming="true"]'
const TRANSCRIPT_SCROLL_SELECTOR = '[data-native-chat-scroll]'
export type NativeChatFindExtraTarget = {
  index: number
  navigationId: number
  restoreOnly?: boolean
}
function rangeElement({ startContainer }: Range) {
  return startContainer instanceof Element ? startContainer : startContainer.parentElement
}
export function isNativeChatFindMessageRange(range: Range): boolean {
  const element = rangeElement(range)
  return Boolean(element?.closest(FIND_TEXT_SELECTOR) && !element.closest(FIND_MATH_SELECTOR))
}
export function isNativeChatFindExtraRange(
  range: Range,
  includeUnsavedStreaming: boolean
): boolean {
  return (
    !isNativeChatFindMessageRange(range) ||
    (includeUnsavedStreaming && rangeElement(range)?.closest(FIND_STREAMING_SELECTOR) != null)
  )
}

/** The message the reader is looking at: the first find row reaching into the transcript's view. */
export function nativeChatFindStartOnScreen(
  root: HTMLElement | null
): NativeChatFindPosition | undefined {
  const scroller = root?.querySelector(TRANSCRIPT_SCROLL_SELECTOR)
  if (!root || !scroller) {
    return undefined
  }
  const top = scroller.getBoundingClientRect().top
  for (const row of root.querySelectorAll<HTMLElement>(`[${FIND_ENTRY_ATTRIBUTE}]`)) {
    if (row.getBoundingClientRect().bottom > top) {
      return { entryId: row.getAttribute(FIND_ENTRY_ATTRIBUTE)!, occurrence: 0 }
    }
  }
  return undefined
}
export function nativeChatFindTargetRange(
  column: Element | null,
  matches: readonly Range[],
  target: NativeChatFindPosition
): Range | undefined {
  const row = column?.querySelector(`[${FIND_ENTRY_ATTRIBUTE}="${CSS.escape(target.entryId)}"]`)
  const inRow = row
    ? matches.filter(
        (match) => row.contains(match.startContainer) && isNativeChatFindMessageRange(match)
      )
    : []
  return inRow[target.occurrence]
}

export function openNativeChatFindFold(column: Element | null, range: Range): boolean {
  const clip = rangeElement(range)?.closest('[data-native-chat-user-message-folded]')
  if (!clip?.id) {
    return false
  }
  const button = column?.querySelector<HTMLButtonElement>(
    `button[aria-controls="${CSS.escape(clip.id)}"][aria-expanded="false"]`
  )
  button?.click()
  return !!button
}
