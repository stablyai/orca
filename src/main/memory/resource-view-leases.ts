/** The part of a WebContents a lease needs; Electron's WebContents satisfies it. */
type LeaseHolder = {
  id: number
  isDestroyed(): boolean
  on(event: 'render-process-gone' | 'did-navigate', listener: () => void): unknown
  once(event: 'destroyed', listener: () => void): unknown
}

// Renderers whose Resources view is showing; each sets and clears its own lease.
const leased = new Set<number>()
const watched = new Set<number>()

/**
 * The Resources panel owns sampling while any renderer's view is showing: the status bar starts no
 * sweep then. A lease ends when the view closes, and also on reload, renderer crash or destroy, so
 * a lost renderer can't hold one.
 */
export function setResourceViewLease(holder: LeaseHolder, active: boolean): void {
  const id = holder.id
  if (!active || holder.isDestroyed()) {
    leased.delete(id)
    return
  }
  leased.add(id)
  if (watched.has(id)) {
    return
  }
  watched.add(id)
  const release = (): void => {
    leased.delete(id)
  }
  holder.on('render-process-gone', release)
  holder.on('did-navigate', release)
  holder.once('destroyed', () => {
    leased.delete(id)
    watched.delete(id)
  })
}

export function hasResourceViewLease(): boolean {
  return leased.size > 0
}

export function resetResourceViewLeasesForTest(): void {
  leased.clear()
  watched.clear()
}
