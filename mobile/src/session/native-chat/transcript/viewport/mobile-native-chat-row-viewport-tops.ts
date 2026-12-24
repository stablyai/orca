import {
  mobileNativeChatDrawnRowBox,
  mobileNativeChatDrawnRowId,
  mobileNativeChatDrawnRows,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'

// Tops of the requested rows relative to the viewport. Missing keys are not drawn.
export function mobileNativeChatRowViewportTops(
  scroller: MobileNativeChatScrollNode,
  keys: readonly string[]
): Map<string, number> {
  const wanted = new Set(keys)
  const found = new Map<string, number>()
  if (wanted.size === 0) {
    return found
  }
  const viewTop = scroller.getBoundingClientRect().top
  const take = (node: Parameters<typeof mobileNativeChatDrawnRowId>[0]): void => {
    const id = mobileNativeChatDrawnRowId(node)
    if (id === undefined || !wanted.has(id) || found.has(id)) {
      return
    }
    found.set(id, node.getBoundingClientRect().top - viewTop)
  }
  const box = mobileNativeChatDrawnRowBox(scroller)
  if (!box) {
    return found
  }
  for (const row of mobileNativeChatDrawnRows(scroller)) {
    take(row)
  }
  if (found.size >= wanted.size) {
    return found
  }
  // Row ids sit on the message itself. Scan only the untagged siblings around it (status lines).
  const scanNested = (node: Parameters<typeof mobileNativeChatDrawnRowId>[0]): void => {
    if (typeof node.querySelectorAll !== 'function') {
      return
    }
    for (const child of Array.from(node.querySelectorAll('[data-testid]'))) {
      take(child)
    }
  }
  for (const child of Array.from(box.children)) {
    if (mobileNativeChatDrawnRowId(child) === undefined) {
      scanNested(child)
    }
  }
  for (let next = box.nextElementSibling; next; next = next.nextElementSibling) {
    if (mobileNativeChatDrawnRowId(next) === undefined) {
      scanNested(next)
    }
  }
  return found
}
