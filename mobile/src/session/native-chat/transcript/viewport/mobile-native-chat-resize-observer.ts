import { freezeDuringInteractiveKeyboardDrag } from '../../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'

const domElementOf = (node: unknown): Element | null =>
  typeof Element !== 'undefined' && node instanceof Element ? node : null

export function observeMobileNativeChatResize(
  viewportNode: unknown,
  contentNode: unknown,
  roots: Pick<MobileNativeChatScrollRoots, 'observeWith' | 'restoreAll'> | undefined,
  onWidth: (width: number) => void,
  onResize: () => void
): (() => void) | undefined {
  const viewport = domElementOf(viewportNode)
  const content = domElementOf(contentNode)
  if (!viewport || !content || typeof ResizeObserver === 'undefined') {
    return undefined
  }
  onWidth(viewport.clientWidth)
  const gated = freezeDuringInteractiveKeyboardDrag(() => {
    onWidth(viewport.clientWidth)
    roots?.restoreAll()
    onResize()
  }, true)
  const observer = new ResizeObserver(gated.run)
  observer.observe(viewport)
  observer.observe(content)
  roots?.observeWith(observer)
  return () => {
    gated.dispose()
    roots?.observeWith(null)
    observer.disconnect()
  }
}
