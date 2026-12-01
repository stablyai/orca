/** The part of a WebContents a lease needs; Electron's WebContents satisfies it. */
type LeaseHolder = {
  id: number
  isDestroyed(): boolean
  on(event: 'render-process-gone' | 'did-navigate', listener: () => void): unknown
  once(event: 'destroyed', listener: () => void): unknown
}

// Per renderer: the newest lease call applied and whether it opened the view.
const leases = new Map<number, { sequence: number; active: boolean }>()
const watched = new Set<number>()

/**
 * The Resources panel owns sampling from the moment main accepts its open: the status bar admits no
 * sweep after that. Each call carries the renderer's increasing sequence number, so a close that
 * arrives late can't end a newer open (hide, minimize and unmount all close this way). Reload,
 * renderer crash and destroy end the lease and forget the sequence, since a new document counts again.
 * Returns whether the call was applied.
 */
export function setResourceViewLease(
  holder: LeaseHolder,
  active: boolean,
  sequence: number
): boolean {
  const id = holder.id
  if (holder.isDestroyed()) {
    leases.delete(id)
    return false
  }
  const current = leases.get(id)
  if (current && sequence <= current.sequence) {
    return false
  }
  leases.set(id, { sequence, active })
  if (!watched.has(id)) {
    watched.add(id)
    const forget = (): void => {
      leases.delete(id)
    }
    holder.on('render-process-gone', forget)
    holder.on('did-navigate', forget)
    holder.once('destroyed', () => {
      leases.delete(id)
      watched.delete(id)
    })
  }
  return true
}

export function hasResourceViewLease(): boolean {
  for (const lease of leases.values()) {
    if (lease.active) {
      return true
    }
  }
  return false
}

export function resetResourceViewLeasesForTest(): void {
  leases.clear()
  watched.clear()
}
