// Pure layout decision for the item comment box: one-row pill vs two-row card.
export const COMMENT_BOX_ONE_LINE_MAX_HEIGHT = 34

export function isCommentBoxExpanded({
  forceOpen,
  text,
  compactTextHeight
}: {
  forceOpen: boolean
  text: string
  compactTextHeight: number
}): boolean {
  return (
    forceOpen ||
    text.includes('\n') ||
    (text !== '' && compactTextHeight > COMMENT_BOX_ONE_LINE_MAX_HEIGHT)
  )
}
