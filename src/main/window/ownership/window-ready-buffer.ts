import type { WebContents } from 'electron'

export type WindowReadyBuffer<T> = {
  deliver: (contents: WebContents, value: T, send: () => void, hold?: boolean) => void
  consume: (contents: WebContents) => T | null
  reset: () => void
}

export function createWindowReadyBuffer<T>(ttlMs: number): WindowReadyBuffer<T> {
  const tracked = new Set<number>()
  const ready = new Set<number>()
  const pending = new Map<number, { readonly value: T; readonly until: number }>()

  const track = (contents: WebContents): void => {
    const id = contents.id
    if (tracked.has(id)) {
      return
    }
    tracked.add(id)
    // A reloaded or crashed renderer has lost its listener until it pulls again.
    const unready = (): void => {
      ready.delete(id)
    }
    contents.on('did-navigate', unready)
    contents.on('render-process-gone', unready)
    contents.once('destroyed', () => {
      tracked.delete(id)
      ready.delete(id)
      pending.delete(id)
    })
  }

  return {
    deliver: (contents, value, send, hold = false) => {
      track(contents)
      if (hold || contents.isLoadingMainFrame() || !ready.has(contents.id)) {
        pending.set(contents.id, { value, until: Date.now() + ttlMs })
        return
      }
      pending.delete(contents.id)
      send()
    },
    consume: (contents) => {
      track(contents)
      ready.add(contents.id)
      const entry = pending.get(contents.id)
      pending.delete(contents.id)
      return entry && Date.now() <= entry.until ? entry.value : null
    },
    reset: () => {
      ready.clear()
      pending.clear()
    }
  }
}
