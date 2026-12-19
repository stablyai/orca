import type { KeyboardLayoutChangeEvent } from '../../../../shared/keybindings/keyboard-layout-events'
import type { KeyboardLayoutSnapshot } from '../../../../shared/keybindings/keyboard-layout-snapshot'

export type ReadSnapshot = () => Promise<KeyboardLayoutSnapshot | null>
type Listener = (read: ReadSnapshot, event?: KeyboardLayoutChangeEvent) => void

export async function readSnapshot(win: Window = window): Promise<KeyboardLayoutSnapshot | null> {
  return win.api?.app?.getKeyboardLayoutSnapshot?.() ?? null
}

function attach(win: Window) {
  const listeners = new Set<Listener>()
  function dispatch(event?: KeyboardLayoutChangeEvent): void {
    // Scope sharing to this dispatch, even when the previous focus read is still pending.
    let snapshot: ReturnType<ReadSnapshot> | undefined
    const read = (): ReturnType<ReadSnapshot> => (snapshot ??= readSnapshot(win))
    for (const listener of listeners) {
      listener(read, event)
    }
  }
  const focus = (): void => dispatch()
  win.addEventListener('focus', focus)
  const unsubscribe = win.api?.app?.onKeyboardLayoutChanged?.(dispatch)
  return {
    listeners,
    dispose() {
      win.removeEventListener('focus', focus)
      unsubscribe?.()
    }
  }
}

const subscriptions = new WeakMap<Window, ReturnType<typeof attach>>()

export function subscribeLayoutRefresh(win: Window, listener: Listener): () => void {
  let subscription = subscriptions.get(win)
  if (!subscription) {
    subscription = attach(win)
    subscriptions.set(win, subscription)
  }
  subscription.listeners.add(listener)
  return () => {
    if (subscription.listeners.delete(listener) && !subscription.listeners.size) {
      subscriptions.delete(win)
      subscription.dispose()
    }
  }
}
