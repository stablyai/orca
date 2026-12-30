import type { WebContents } from 'electron'

export type WindowReadyBuffer<T> = {
  deliver: (contents: WebContents, value: T, send: () => void, hold?: boolean) => void
  consume: (contents: WebContents) => T | null
  /** Drops what every window holds, keeping which renderers are ready. */
  discardPending: () => void
  reset: () => void
}

export function createWindowReadyBuffer<T>(ttlMs: number): WindowReadyBuffer<T> {
  const tracked = new Set<number>()
  const ready = new Set<number>()
  const pending = new Map<
    number,
    { readonly value: T; readonly until: number; readonly send: () => void }
  >()

  const flushAfterLoad = (contents: WebContents): void => {
    const entry = pending.get(contents.id)
    if (!entry || contents.isLoadingMainFrame() || !ready.has(contents.id)) {
      return
    }
    pending.delete(contents.id)
    if (Date.now() <= entry.until) {
      entry.send()
    }
  }

  const track = (contents: WebContents): void => {
    const id = contents.id
    if (tracked.has(id)) {
      return
    }
    tracked.add(id)
    const awaitNextPull = (): void => {
      ready.delete(id)
    }
    contents.on('did-navigate', awaitNextPull)
    // A pull can land before the main frame finishes loading; a send held meanwhile goes out then.
    contents.on('did-stop-loading', () => flushAfterLoad(contents))
    contents.on('render-process-gone', awaitNextPull)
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
        pending.set(contents.id, { value, until: Date.now() + ttlMs, send })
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
    discardPending: () => {
      pending.clear()
    },
    reset: () => {
      ready.clear()
      pending.clear()
    }
  }
}
