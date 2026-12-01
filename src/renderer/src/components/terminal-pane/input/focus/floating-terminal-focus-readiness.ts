import type { FocusTerminalPaneDetail } from '@/constants/terminal'

type FocusReceiver = (detail: FocusTerminalPaneDetail) => void

const readyReceivers = new Map<string, FocusReceiver>()
let pending: FocusTerminalPaneDetail | undefined
let removePending: (() => void) | undefined

export function requestFloatingTerminalLeafFocus(detail: FocusTerminalPaneDetail): void {
  if (detail.signal?.aborted) {
    return
  }
  const receiver = readyReceivers.get(detail.tabId)
  if (receiver) {
    receiver(detail)
    return
  }
  removePending?.()
  const cancel = (): void => {
    detail.signal?.removeEventListener('abort', cancel)
    if (pending === detail) {
      pending = undefined
      removePending = undefined
    }
  }
  pending = detail
  removePending = cancel
  detail.signal?.addEventListener('abort', cancel, { once: true })
}

export function registerFloatingTerminalFocusReceiver(
  tabId: string,
  receiver: FocusReceiver
): () => void {
  readyReceivers.set(tabId, receiver)
  if (pending?.tabId === tabId) {
    const detail = pending
    removePending?.()
    if (!detail.signal?.aborted) {
      receiver(detail)
    }
  }
  return () => {
    if (readyReceivers.get(tabId) === receiver) {
      readyReceivers.delete(tabId)
    }
  }
}
