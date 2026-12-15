import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'
import { DEFAULT_ROW_TYPOGRAPHY } from '../native-chat/viewport/virtualization/native-chat-row-height-estimate'

export function botGroupRowsToMount(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  items: VirtualItem[],
  messages: readonly BotGroupMessage[],
  quotedMessageId: string | undefined
): VirtualItem[] {
  const { range, scrollRect, elementsCache } = virtualizer
  const last = items.at(-1)
  if (!range || !scrollRect?.height || !last) {
    return items
  }

  // A single room post can contain several screens of replies, even in the preview.
  const { lineHeightPx, charsPerLine } = DEFAULT_ROW_TYPOGRAPHY
  const budget = (2 * scrollRect.height * charsPerLine) / lineHeightPx
  const edge = (index: number, limit: number) => {
    const step = Math.sign(limit - index)
    let chars = 0
    while (index !== limit && chars < budget) {
      index += step
      for (const turn of messages[index]?.turns ?? []) {
        chars += turn.reply?.length ?? 0
      }
    }
    return index
  }

  const start = edge(range.startIndex, items[0].index)
  const end = edge(range.endIndex, last.index)
  if (start === items[0].index && end === last.index) {
    return items
  }

  // Keep already mounted posts in the original range for text selection and focus.
  return items.filter(
    (item) =>
      (item.index >= start && item.index <= end) ||
      item.key === quotedMessageId ||
      elementsCache.has(item.key)
  )
}
