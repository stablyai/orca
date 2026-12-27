import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'

type VisibleRow = { key: string; index?: number; isViewable: boolean }
type Target = Pick<MobileNativeChatItemJump, 'rowKey' | 'complete'> & { index: number }

export function createMobileNativeChatListJump() {
  let visible: readonly VisibleRow[] = []
  let target: Target | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  function cancel() {
    clearTimeout(retry)
    target = undefined
    attempts = 0
  }
  function land() {
    const current = target
    if (
      !current ||
      !visible.some(
        (row) => row.isViewable && row.key === current.rowKey && row.index === current.index
      )
    ) {
      return false
    }
    cancel()
    current.complete()
    return true
  }
  return {
    needsScroll(next: Target) {
      const pending = target?.index === next.index && target.rowKey === next.rowKey
      if (!pending) {
        cancel()
      }
      target = next
      return !land() && !pending
    },
    visible(rows: readonly VisibleRow[]) {
      visible = rows
      land()
    },
    // A scroll estimate only mounts the window. Only a viewability event confirms arrival.
    unmeasured(index: number, retryScroll: () => void) {
      if (target?.index !== index || attempts >= 3) {
        return false
      }
      attempts++
      clearTimeout(retry)
      retry = setTimeout(retryScroll, 150)
      return true
    },
    cancel
  }
}
