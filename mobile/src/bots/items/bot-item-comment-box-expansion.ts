// Pure layout decision for the item comment box: one-row pill vs two-row card.
export type CompactTextMeasurement = {
  compactTextHeight: number
  oneLineHeight: number
}

export const ZERO_COMPACT_TEXT_MEASUREMENT: CompactTextMeasurement = {
  compactTextHeight: 0,
  oneLineHeight: 0
}

export function clearCompactTextHeight(current: CompactTextMeasurement): CompactTextMeasurement {
  return current.compactTextHeight === 0 ? current : { ...current, compactTextHeight: 0 }
}

export function isCommentBoxExpanded({
  forceOpen,
  text,
  compactTextHeight,
  oneLineHeight
}: {
  forceOpen: boolean
  text: string
  compactTextHeight: number
  oneLineHeight: number
}): boolean {
  return (
    forceOpen ||
    text.includes('\n') ||
    (text !== '' && oneLineHeight > 0 && compactTextHeight > oneLineHeight * 1.5)
  )
}
