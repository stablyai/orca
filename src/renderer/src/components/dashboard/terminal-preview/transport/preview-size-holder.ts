import type { RemoteRuntimeMultiplexedTerminal } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-contracts'

type Grid = { cols: number; rows: number }

const listeners = new Set<() => void>()

export function subscribePreviewPhoneHold(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifyPreviewPhoneHold(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Follows who holds a remote preview's size, since claiming during a phone's hold would end it. */
export function createPreviewSizeHolder(getStream: () => RemoteRuntimeMultiplexedTerminal | null) {
  /** Null until the host reports who holds the size. */
  let phoneHeld: boolean | null = null
  let phoneDriving = false
  /** A size asked for before that report; dropped, never replayed, if a phone holds it. */
  let waiting: Grid | null = null

  const claim = ({ cols, rows }: Grid): boolean => getStream()?.claimViewport(cols, rows) ?? false

  function noteHolder(held: boolean): void {
    const grid = waiting
    phoneHeld = held
    waiting = null
    if (grid && !held) {
      claim(grid)
    }
    notifyPreviewPhoneHold()
  }

  return {
    phoneHold: (): 'driving' | 'held' | null =>
      phoneHeld ? (phoneDriving ? 'driving' : 'held') : null,
    fitChanged: (mode: string): void => noteHolder(mode === 'mobile-fit'),
    driverChanged: (kind: string): void => {
      phoneDriving = kind === 'mobile'
      // Why: the client drops a 0x0 hold event; this one always follows it at subscribe.
      noteHolder(phoneHeld ?? false)
    },
    fit: (grid: Grid): Grid | null => {
      if (phoneHeld === null) {
        waiting = grid
      }
      return phoneHeld === false && claim(grid) ? grid : null
    }
  }
}
