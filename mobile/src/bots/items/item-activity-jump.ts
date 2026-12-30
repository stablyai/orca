/** Where a jump to the end goes. Activity uses the shared follower; a page with none scrolls itself. */
export type ItemActivityJump =
  | { kind: 'follower' }
  | { kind: 'page'; claim: { target: number } | null }

/**
 * The shared follower scrolls only when activity events exist. A long description with none is
 * still past the view, and on web that scroll must be claimed or it is read as the reader.
 */
export function itemActivityJump(input: {
  hasActivity: boolean
  offset: number
  contentHeight: number
  viewHeight: number
}): ItemActivityJump {
  if (input.hasActivity) {
    return { kind: 'follower' }
  }
  const target = Math.max(0, input.contentHeight - input.viewHeight)
  return {
    kind: 'page',
    claim: Math.abs(target - input.offset) > 1 ? { target } : null
  }
}
