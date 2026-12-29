import { lineOnScreen } from '../../../../platform/status-bar/line-on-screen'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import { mobileNativeChatRowId, rowElement } from './mobile-native-chat-user-rows'

/** The line on screen, by its position in its row, so it is found again once the row is redrawn. */
export type MobileNativeChatReadingMark = {
  key: string
  line: { path: number[]; text: string }
  /** From the top of the view. */
  top: number
}

const ROW_PREFIX = mobileNativeChatRowId('')
const TEXT_SAMPLE = 60
const sampleOf = (element: Element): string => element.textContent?.slice(0, TEXT_SAMPLE) ?? ''

/** What is above a line in a long message can come back at another height, so the row's top is not enough. */
export function mobileNativeChatReadingMark(
  scroller: unknown,
  rowBox: unknown
): MobileNativeChatReadingMark | null {
  const line = scroller instanceof HTMLElement ? lineOnScreen(scroller) : null
  if (!line || !(rowBox instanceof HTMLElement) || !rowBox.contains(line.element)) {
    return null
  }
  const path: number[] = []
  let row = line.element
  for (; row.parentElement && row.parentElement !== rowBox; row = row.parentElement) {
    path.unshift(Array.prototype.indexOf.call(row.parentElement.children, row))
  }
  const id = row.getAttribute('data-testid')
  return id?.startsWith(ROW_PREFIX)
    ? {
        key: id.slice(ROW_PREFIX.length),
        line: { path, text: sampleOf(line.element) },
        top: line.top
      }
    : null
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
  const node = row && mobileNativeChatMarkedLine(row, mark.line)
  return node
    ? node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - mark.top
    : undefined
}

export function mobileNativeChatMarkedLine(
  row: Element,
  line: MobileNativeChatReadingMark['line']
): Element | undefined {
  let node: Element | undefined = row
  for (const index of line.path) {
    node = node?.children[index]
  }
  return node && sampleOf(node) === line.text ? node : undefined
}
