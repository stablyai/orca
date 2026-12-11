import {
  createContext,
  useCallback,
  useRef,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type EffectCallback
} from 'react'

type LifetimeEffect = EffectCallback
type Connection = {
  effect: LifetimeEffect
  dispose: ReturnType<EffectCallback>
  connected: boolean
}

class PaneLifetime {
  /** Unmount or conversation swap ended this lifetime in commit, before passive effect cleanup. */
  closed = false
  private visible = true
  setVisible(visible: boolean): void {
    this.visible = visible
  }
  private connections = new Map<string, Connection>()
  private generation = 0

  private remove(id: string, connection: Connection): void {
    if (this.connections.get(id) === connection) {
      this.connections.delete(id)
      connection.dispose?.()
    }
  }

  connect(id: string, effect: LifetimeEffect): () => void {
    let connection = this.connections.get(id)
    if (connection && connection.effect !== effect) {
      this.remove(id, connection)
      connection = undefined
    }
    connection ??= { effect, dispose: effect(), connected: true }
    connection.connected = true
    this.connections.set(id, connection)
    const current = connection
    return () => {
      current.connected = false
      queueMicrotask(() => {
        if (this.visible && !current.connected) {
          this.remove(id, current)
        }
      })
    }
  }

  prune = (): void => {
    if (this.visible) {
      for (const [id, connection] of this.connections) {
        if (!connection.connected) {
          this.remove(id, connection)
        }
      }
    }
  }

  retain = (): (() => void) => {
    const generation = ++this.generation
    return () => {
      queueMicrotask(() => {
        if (generation === this.generation) {
          this.disposeAllSync()
        }
      })
    }
  }

  /** Synchronously disposes every live connection when a slot swaps to another conversation. */
  disposeAllSync = (): void => {
    for (const [id, connection] of this.connections) {
      this.remove(id, connection)
    }
  }
}

const Lifetime = createContext<PaneLifetime | null>(null)
const PaneVisible = createContext(true)
const PaneShown = createContext(true)

/** Whether the pane is on screen; false for a pane kept connected while a workspace hands off to it. */
export function useNativeChatPaneShown(): boolean {
  return useContext(PaneShown)
}

/** Whether the enclosing chat pane is currently visible (false while hidden under Activity). */
export function useNativeChatPaneVisible(): boolean {
  return useContext(PaneVisible)
}

/** Own only conversation lifetimes here; subscriptions and DOM effects stay inside Activity. */
export function NativeChatPaneLifetime({
  isVisible,
  shown = isVisible,
  conversationKey,
  children
}: {
  isVisible: boolean
  shown?: boolean
  /** Identifies the chat occupying this slot; changing it releases the previous chat's lifetime effects without remounting. */
  conversationKey?: string
  children: React.ReactNode
}) {
  const [ownerState, setOwnerState] = useState(() => ({
    key: conversationKey,
    owner: new PaneLifetime()
  }))
  let owner = ownerState.owner
  if (ownerState.key !== conversationKey) {
    owner = new PaneLifetime()
    setOwnerState({ key: conversationKey, owner })
  }
  const committedOwnerRef = useRef(owner)
  // Dispose an outgoing conversation's connections synchronously on slot swap, before the incoming chat's effects run.
  useLayoutEffect(() => {
    const previous = committedOwnerRef.current
    if (previous !== owner) {
      committedOwnerRef.current = owner
      previous.disposeAllSync()
    }
    owner.setVisible(isVisible)
  }, [isVisible, owner])
  // Sits outside Activity, so hiding never triggers cleanup; only unmount or conversation swap does.
  useLayoutEffect(() => {
    owner.closed = false
    return () => {
      owner.closed = true
    }
  }, [owner])
  useEffect(() => owner.retain(), [owner])
  useEffect(() => {
    queueMicrotask(owner.prune)
  }, [isVisible, owner])
  return (
    <Lifetime value={owner}>
      <PaneVisible value={isVisible}>
        <PaneShown value={shown}>{children}</PaneShown>
      </PaneVisible>
    </Lifetime>
  )
}

export function useNativeChatPaneLifetimeOpen(): () => boolean {
  const owner = useContext(Lifetime)
  return useCallback(() => owner?.closed !== true, [owner])
}

export function useNativeChatPaneLifetimeEffect(setup: EffectCallback) {
  const owner = useContext(Lifetime)
  const id = useId()
  useEffect(() => (owner ? owner.connect(id, setup) : setup()), [setup, id, owner])
}

export function useNativeChatPaneMountedRef() {
  const mounted = useRef(true)
  useNativeChatPaneLifetimeEffect(
    useCallback(() => {
      mounted.current = true
      return () => {
        mounted.current = false
      }
    }, [])
  )
  return mounted
}
