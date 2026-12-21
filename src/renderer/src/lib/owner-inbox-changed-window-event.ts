import type { OwnerInboxChange } from '../../../shared/owner-inbox/owner-inbox-entry'

const OWNER_INBOX_CHANGED_EVENT = 'orca:owner-inbox-changed'

export function emitOwnerInboxChangedWindowEvent(change: OwnerInboxChange): void {
  window.dispatchEvent(
    new CustomEvent<OwnerInboxChange>(OWNER_INBOX_CHANGED_EVENT, { detail: change })
  )
}

/** Hears changes to what agent sessions keep for their owner: this window's and the runtime's. */
export function onOwnerInboxChanged(listener: (change: OwnerInboxChange) => void): () => void {
  const handle = (event: Event): void => {
    if (event instanceof CustomEvent && event.detail) {
      listener(event.detail)
    }
  }
  window.addEventListener(OWNER_INBOX_CHANGED_EVENT, handle)
  const stopRuntime = window.api.runtime.onOwnerInboxChanged?.(listener)
  return () => {
    window.removeEventListener(OWNER_INBOX_CHANGED_EVENT, handle)
    stopRuntime?.()
  }
}
