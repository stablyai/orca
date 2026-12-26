import { useEffect, useEffectEvent, useMemo, useState, type RefObject } from 'react'
import { defaultRangeExtractor, type Range } from '@tanstack/react-virtual'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'

type SelectedRows = { first: string; last: string }

function selectedRows(
  scroll: HTMLElement,
  messages: readonly BotGroupMessage[]
): SelectedRows | null {
  const selection = scroll.ownerDocument.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) {
    return null
  }
  const range = selection.getRangeAt(0)
  const list = scroll.querySelector('[data-bot-group-window]')
  if (!list || !range.intersectsNode(list)) {
    return null
  }
  function endpoint(node: Node): string | undefined {
    const element = node instanceof Element ? node : node.parentElement
    const row = element?.closest<HTMLElement>('[data-bot-group-window] > [data-index]')
    return row?.parentElement === list ? messages[Number(row.dataset.index)]?.id : undefined
  }
  let first = endpoint(range.startContainer)
  let last = endpoint(range.endContainer)
  if (!first || !last) {
    // A drag can start or finish in a spacer or outside the transcript.
    for (const row of list.children) {
      const index = row.getAttribute('data-index')
      if (index !== null && range.intersectsNode(row)) {
        last = messages[Number(index)]?.id
        first ??= last
      }
    }
  }
  return first && last ? { first, last } : null
}

function allMessages(range: Range): number[] {
  return Array.from({ length: range.count }, (_, index) => index)
}

export function useBotGroupMessageRange(
  messages: readonly BotGroupMessage[],
  scrollRef: RefObject<HTMLDivElement | null>,
  isVisible: boolean,
  findActive: boolean
) {
  const [selected, setSelected] = useState<SelectedRows | null>(null)
  const update = useEffectEvent(() => {
    const next = scrollRef.current ? selectedRows(scrollRef.current, messages) : null
    if (next?.first !== selected?.first || next?.last !== selected?.last) {
      setSelected(next)
    }
  })
  useEffect(() => {
    const doc = scrollRef.current?.ownerDocument
    if (!isVisible || !doc) {
      return
    }
    doc.addEventListener('selectionchange', update)
    update()
    return () => doc.removeEventListener('selectionchange', update)
  }, [isVisible, scrollRef])

  return useMemo(() => {
    if (findActive) {
      return allMessages
    }
    if (!selected) {
      return defaultRangeExtractor
    }
    // Unmounting either end silently shortens the browser's selection.
    const first = messages.findIndex((message) => message.id === selected.first)
    const last = messages.findIndex((message) => message.id === selected.last)
    if (first === -1 || last < first) {
      return defaultRangeExtractor
    }
    return (range: Range) => {
      const visible = defaultRangeExtractor(range)
      const rows = new Set(visible)
      for (let index = first; index <= last; index += 1) {
        rows.add(index)
      }
      return Array.from(rows).sort((a, b) => a - b)
    }
  }, [findActive, messages, selected])
}
