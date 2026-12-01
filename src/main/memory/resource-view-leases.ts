/** The part of a WebContents a lease needs; Electron's WebContents satisfies it. */
type LeaseHolder = {
  id: number
  isDestroyed(): boolean
  on(event: 'render-process-gone' | 'did-navigate', listener: () => void): unknown
  once(event: 'destroyed', listener: () => void): unknown
}

type Lease = { sequence: number; active: boolean; surfaceShown: () => boolean }

// Per renderer: the newest lease call applied and whether it opened the view.
const leases = new Map<number, Lease>()
const watched = new Set<number>()

/**
 * The Resources panel owns sampling from the moment main accepts its open: the status bar admits no
 * sweep after that. Each call carries the renderer's increasing sequence number, so a close that
 * arrives late can't end a newer open. A lease counts only while its window is shown and not
 * minimized, read by main itself, so a hidden, minimized or hung renderer never holds ownership by
 * failing to send its close. A renderer that stops responding keeps its lease while its window stays
 * shown: it still owns sampling, and when it recovers it carries on with the generation main still
 * holds, so the two never disagree. Reload, crash and destroy end the lease and forget the sequence;
 * a new document counts again, and the IPC layer refuses messages from a retired one.
 * Returns whether the call was applied.
 */
export function setResourceViewLease(
  holder: LeaseHolder,
  active: boolean,
  sequence: number,
  surfaceShown: () => boolean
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
  leases.set(id, { sequence, active, surfaceShown })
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
    if (lease.active && lease.surfaceShown()) {
      return true
    }
  }
  return false
}

export function resetResourceViewLeasesForTest(): void {
  leases.clear()
  watched.clear()
}
