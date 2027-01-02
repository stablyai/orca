type TabStripScrollInput = {
  tabX: number
  tabWidth: number
  viewportWidth: number
  contentWidth: number
  currentOffset: number
  margin?: number
  rtl?: boolean
}

type TabStripItemSpanInput = {
  keys: readonly string[]
  widths: Readonly<Record<string, number>>
  activeKey: string | undefined
  paddingHorizontal?: number
  gap?: number
  rtl?: boolean
}

type TabStripItemSpan = {
  tabX: number
  tabWidth: number
  contentWidth: number
}

export function resolveTabStripItemSpan({
  keys,
  widths,
  activeKey,
  paddingHorizontal = 0,
  gap = 0,
  rtl = false
}: TabStripItemSpanInput): TabStripItemSpan | undefined {
  let left = paddingHorizontal
  let span: { tabX: number; tabWidth: number } | undefined
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!
    const width = Object.hasOwn(widths, key) ? widths[key] : undefined
    if (width === undefined || width <= 0 || !Number.isFinite(width)) {
      return undefined
    }
    if (i > 0) {
      left += gap
    }
    if (key === activeKey) {
      span = { tabX: left, tabWidth: width }
    }
    left += width
  }
  if (!span) {
    return undefined
  }
  const contentWidth = left + paddingHorizontal
  return {
    tabX: rtl ? contentWidth - (span.tabX + span.tabWidth) : span.tabX,
    tabWidth: span.tabWidth,
    contentWidth
  }
}

export function resolveTabStripScrollOffset({
  tabX,
  tabWidth,
  viewportWidth,
  contentWidth,
  currentOffset,
  margin = 12,
  rtl = false
}: TabStripScrollInput): number {
  const maxOffset = Math.max(0, contentWidth - viewportWidth)
  if (viewportWidth <= 0) {
    return currentOffset
  }

  const visibleStart = currentOffset
  const visibleEnd = currentOffset + viewportWidth
  const tabStart = tabX
  const tabEnd = tabX + tabWidth

  let nextOffset = currentOffset
  if (tabWidth + 2 * margin >= viewportWidth) {
    nextOffset = rtl ? tabEnd + margin - viewportWidth : tabStart - margin
  } else if (tabStart < visibleStart + margin) {
    nextOffset = tabStart - margin
  } else if (tabEnd > visibleEnd - margin) {
    nextOffset = tabEnd + margin - viewportWidth
  }

  return Math.min(Math.max(0, nextOffset), maxOffset)
}
