export type HostIntegrationRead<Status> =
  | { state: 'loading' }
  | { state: 'error' }
  | { state: 'ready'; status: Status }

export type HostIntegrationReadListener<Status> = (
  next: HostIntegrationRead<Status>,
  supersedesReads: boolean
) => void

export type HostIntegrationReadBus<Status> = {
  subscribe: (hostKey: string, listener: HostIntegrationReadListener<Status>) => () => void
  publish: (
    hostKey: string,
    next: HostIntegrationRead<Status>,
    supersedesReads: boolean,
    exclude?: HostIntegrationReadListener<Status> | null
  ) => void
}

/** Shares live host-scoped integration reads/mutations across sibling Settings panes and sidebar navigation. */
export function createHostIntegrationReadBus<Status>(): HostIntegrationReadBus<Status> {
  const listenersByHostKey = new Map<string, Set<HostIntegrationReadListener<Status>>>()
  return {
    subscribe(hostKey, listener) {
      let listeners = listenersByHostKey.get(hostKey)
      if (!listeners) {
        listeners = new Set()
        listenersByHostKey.set(hostKey, listeners)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          listenersByHostKey.delete(hostKey)
        }
      }
    },
    publish(hostKey, next, supersedesReads, exclude) {
      const listeners = listenersByHostKey.get(hostKey)
      if (!listeners) {
        return
      }
      for (const listener of listeners) {
        if (listener !== exclude) {
          listener(next, supersedesReads)
        }
      }
    }
  }
}
