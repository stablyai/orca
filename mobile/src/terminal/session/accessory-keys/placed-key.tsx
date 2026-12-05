import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/**
 * One mounted control for a built-in key, from mount to removal. Its press state is keyed by its
 * own token, never by the key's id, so two controls showing one key (a toolbar ⌫ and the D-pad's)
 * share none of it, and a control that left can neither act nor touch the next one's: react-native-
 * web can still call a removed control's handlers (a long press timer cleared only after paint, a
 * keyup listener left on the document).
 */
export type KeyLease = {
  /** This control's own key for press state; never a key id or any other row key's id. */
  readonly token: string
  /** False from the commit that removes the control; every handler checks it first. */
  live: boolean
}

export const PLACED_KEY_TOKEN_PREFIX = 'placed#'

let nextSerial = 0

function createKeyLease(): KeyLease {
  nextSerial += 1
  return { token: `${PLACED_KEY_TOKEN_PREFIX}${String(nextSerial)}`, live: true }
}

/**
 * Gives `children` a lease for as long as this control is mounted, and retires it in the commit
 * that removes the control, before any timer or event can reach it. Put the React key on this
 * element, so a reorder keeps the control and its lease.
 */
export function PlacedKey({
  onRetire,
  children
}: {
  /** Ends exactly what this control started; called once per removal. */
  onRetire: (token: string) => void
  children: (lease: KeyLease) => ReactNode
}) {
  // Live from the first render, so no handler can ever see an uninitialized lease.
  const [lease] = useState(createKeyLease)
  const retireRef = useRef(onRetire)
  useLayoutEffect(() => {
    retireRef.current = onRetire
  })
  useLayoutEffect(() => {
    // StrictMode replays setup after a cleanup on a mounted control; it is live again.
    lease.live = true
    return () => {
      lease.live = false
      retireRef.current(lease.token)
    }
  }, [lease])
  return children(lease)
}
