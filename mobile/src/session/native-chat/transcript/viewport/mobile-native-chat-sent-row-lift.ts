/** Only the top of a long message shows over the composer: enough to see the words leave the box. */
const MAX_HEIGHT = 120
const CUT_FADE = 'linear-gradient(#000 60%, transparent)'

export type MobileNativeChatSentRowLift = { follow: (row: HTMLElement) => void; drop: () => void }

/**
 * A sent row starts its glide under the composer, where its words would be hidden. Until it is clear, a copy
 * of it is drawn over the composer in the same place.
 */
export function liftMobileNativeChatSentRow(
  row: HTMLElement,
  scroller: { getBoundingClientRect: () => { bottom: number } },
  clearance: () => number
): MobileNativeChatSentRowLift | null {
  const root = row.closest<HTMLElement>('[data-testid="native-chat-view"]')
  const copy = row.cloneNode(true)
  if (!root || !(copy instanceof HTMLElement)) {
    return null
  }
  const { width, height } = row.getBoundingClientRect()
  const drawn = Math.min(height, MAX_HEIGHT)
  copy.inert = true
  root.appendChild(copy)
  copy.removeAttribute('data-testid')
  copy.setAttribute('aria-hidden', 'true')
  Object.assign(copy.style, {
    position: 'absolute',
    top: '0',
    left: '0',
    width: `${width}px`,
    height: `${drawn}px`,
    margin: '0',
    overflow: 'hidden',
    pointerEvents: 'none',
    zIndex: '1',
    ...(drawn < height ? { maskImage: CUT_FADE, webkitMaskImage: CUT_FADE } : {})
  })
  const drop = (): void => copy.remove()
  return {
    follow: (current) => {
      const at = current.getBoundingClientRect()
      if (at.top + drawn <= scroller.getBoundingClientRect().bottom - clearance()) {
        drop()
        return
      }
      const from = root.getBoundingClientRect()
      copy.style.transform = `translate(${at.left - from.left}px, ${at.top - from.top}px)`
    },
    drop
  }
}
