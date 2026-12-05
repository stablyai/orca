import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { KeyRowTouch } from './use-terminal-key-row-touch'

/**
 * One mounted control for a key, from mount to removal. Press state the control starts is tagged
 * with its lease, so a control that left can neither act nor touch what the next control showing
 * that key starts: react-native-web can still call a removed control's handlers (a long press timer
 * cleared only after paint, a keyup listener left on the document).
 */
export type KeyLease = {
  readonly id: string
  /** False from the commit that removes the control; every handler checks it first. */
  live: boolean
  /** The touch this control armed, until its own press uses the arm or the control leaves. */
  armedOn: KeyRowTouch | null
  /** Stops this control's latest hold, if that hold still owns the session's repeat. */
  stopHold: () => void
}

const NO_STOP = () => {}

function createKeyLease(id: string): KeyLease {
  return { id, live: true, armedOn: null, stopHold: NO_STOP }
}

/**
 * Gives `children` a lease for as long as this control is mounted, and retires it in the commit
 * that removes the control, before any timer or event can reach it.
 */
export function PlacedKey({
  id,
  onRetire,
  children
}: {
  id: string
  /** Ends exactly what this control started; called once per removal. */
  onRetire: (lease: KeyLease) => void
  children: (lease: KeyLease) => ReactNode
}) {
  // Live from the first render, so no handler can ever see an uninitialized lease.
  const [lease] = useState(() => createKeyLease(id))
  const retireRef = useRef(onRetire)
  useLayoutEffect(() => {
    retireRef.current = onRetire
  })
  useLayoutEffect(() => {
    // StrictMode replays setup after a cleanup on a mounted control; it is live again.
    lease.live = true
    return () => {
      lease.live = false
      retireRef.current(lease)
    }
  }, [lease])
  return children(lease)
}

/** Ends what the lease itself holds: its repeat, if still the session's, and its unused arm. */
export function releaseKeyLease(lease: KeyLease): void {
  lease.stopHold()
  lease.stopHold = NO_STOP
  lease.armedOn?.disarm(lease.id)
  lease.armedOn = null
}

export const NO_HOLD_STOP: () => void = NO_STOP
