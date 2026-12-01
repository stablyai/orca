import { Platform, type ScrollViewInstance } from 'react-native'

export function scrollViewElement(view: ScrollViewInstance | null): HTMLElement | null {
  if (Platform.OS !== 'web' || typeof HTMLElement === 'undefined') {
    return null
  }
  const node: unknown =
    view && 'getScrollableNode' in view && typeof view.getScrollableNode === 'function'
      ? view.getScrollableNode()
      : view
  return node instanceof HTMLElement ? node : null
}
