import { lineOnScreen } from '../../../../platform/status-bar/line-on-screen'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import { mobileNativeChatRowId, rowElement } from './mobile-native-chat-user-rows'

/** The line on screen, by its position in its row, so it is found again once the row is redrawn. */
export type MobileNativeChatReadingMark = {
  key: string
  path: number[]
  text: string
  original: WeakRef<Element>
  /** From the top of the view. */
  top: number
}

const ROW_PREFIX = mobileNativeChatRowId('')

/** What is above a line in a long message can come back at another height, so the row's top is not enough. */
export function mobileNativeChatReadingMark(
  scroller: unknown,
  rowBox: unknown
): MobileNativeChatReadingMark | null {
  const line = scroller instanceof HTMLElement ? lineOnScreen(scroller) : null
  if (!line || !(rowBox instanceof HTMLElement) || !rowBox.contains(line.element)) {
    return null
  }
  const address = mobileNativeChatRowAddress(line.element, rowBox)
  return address
    ? {
        ...address,
        text: line.element.textContent ?? '',
        original: new WeakRef(line.element),
        top: line.top
      }
    : null
}

export function mobileNativeChatRowAddress(
  element: Element,
  rowBox: Element
): { key: string; path: number[] } | null {
  const path: number[] = []
  let row = element
  for (; row.parentElement && row.parentElement !== rowBox; row = row.parentElement) {
    path.unshift(Array.prototype.indexOf.call(row.parentElement.children, row))
  }
  const id = row.getAttribute('data-testid')
  return id?.startsWith(ROW_PREFIX) ? { key: id.slice(ROW_PREFIX.length), path } : null
}

/** How far the marked line is from where it was; undefined when it is not drawn or no longer there. */
export function mobileNativeChatMarkDrift(
  mark: MobileNativeChatReadingMark,
  scroller: unknown,
  rowBox: unknown,
  keys: Pick<MobileNativeChatRowKeys, 'current'>
): number | undefined {
  if (!(scroller instanceof HTMLElement) || !(rowBox instanceof HTMLElement)) {
    return undefined
  }
  const row = rowElement(rowBox, mark.key) ?? rowElement(rowBox, keys.current(mark.key) ?? '')
  const node = row && mobileNativeChatMarkedElement(row, mark.path)
  const text = node?.textContent
  // Only the original paragraph can keep streaming. A replacement must match in full.
  const matches =
    text === mark.text ||
    (mark.text.length > 0 && node === mark.original.deref() && text?.startsWith(mark.text))
  return node && matches
    ? node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - mark.top
    : undefined
}

export function mobileNativeChatMarkedElement(row: Element, path: number[]): Element | undefined {
  let node: Element | undefined = row
  for (const index of path) {
    node = node?.children[index]
  }
  return node
}
