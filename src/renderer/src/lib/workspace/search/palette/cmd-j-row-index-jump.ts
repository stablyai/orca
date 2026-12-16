import { useAppStore } from '@/store/index'

const listeners = new Set<() => void>()
// The shortcut can arrive before the lazy palette mounts. Only that opening can consume it.
const pending = new WeakMap<object, number>()

export function subscribeCmdJRowIndexJump(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitCmdJRowIndexJump(index: number): void {
  const { activeModal, modalData } = useAppStore.getState()
  if (activeModal !== 'worktree-palette') {
    return
  }
  pending.set(modalData, index)
  notify()
}

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function pendingCmdJRowIndex(session: object | null): number | undefined {
  return session ? pending.get(session) : undefined
}

export function consumeCmdJRowIndex(session: object): boolean {
  if (!pending.delete(session)) {
    return false
  }
  notify()
  return true
}
