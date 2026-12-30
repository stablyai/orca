import { useAppStore } from '@/store/index'
import { createListenerSet } from '../../../../../../shared/collections/listener-set'

const listeners = createListenerSet()
// The shortcut can arrive before the lazy palette mounts. Only that opening can consume it.
const pending = new WeakMap<object, number>()

export const subscribeCmdJRowIndexJump = listeners.subscribe

function cancelPendingJump(): void {
  consumeCmdJRowIndex(useAppStore.getState().modalData)
}

export function emitCmdJRowIndexJump(index: number): void {
  const { activeModal, modalData } = useAppStore.getState()
  if (activeModal !== 'worktree-palette') {
    return
  }
  pending.set(modalData, index)
  window.addEventListener('blur', cancelPendingJump, { once: true })
  listeners.notify()
}

export function pendingCmdJRowIndex(session: object | null): number | undefined {
  return session ? pending.get(session) : undefined
}

export function consumeCmdJRowIndex(session: object): boolean {
  if (!pending.delete(session)) {
    return false
  }
  window.removeEventListener('blur', cancelPendingJump)
  listeners.notify()
  return true
}
