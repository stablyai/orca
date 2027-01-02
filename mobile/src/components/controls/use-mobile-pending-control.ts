import { useRef, useState } from 'react'
import { triggerSelection } from '../../platform/haptics/haptics'
import { heldSendControl, holdSend, useHeldSend } from './held-sends'

/**
 * MobilePendingButton's rule for a group of controls that each send and wait: one send at a time,
 * which control started it (that one shows `pending`), and the tick as it starts. `holdAccepted`
 * keeps an accepted send pending, for a card the host retires by remounting it. `holdKey` names
 * the occurrence, so a send in flight stays locked across a remount of the same card elsewhere;
 * an accepted hold stays with the mount, so a remount restores controls a host left actionable.
 */
export function useMobilePendingControl<Control extends string>(
  options: { holdAccepted?: boolean; holdKey?: string } = {}
): {
  pending: Control | null
  /** The send's verdict, or false when another send is already out. */
  run: (control: Control, send: () => Promise<boolean>) => Promise<boolean>
} {
  const { holdKey } = options
  const [local, setLocal] = useState<Control | null>(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this hook's run(control: Control) writes under a key, and a key names one card occurrence.
  const held = useHeldSend(holdKey) as Control | null
  // Closes same-frame double taps before React disables the controls.
  const pendingRef = useRef<Control | null>(null)
  const set = (control: Control | null): void => {
    pendingRef.current = control
    setLocal(control)
  }
  const run = async (control: Control, send: () => Promise<boolean>): Promise<boolean> => {
    if (pendingRef.current !== null || heldSendControl(holdKey) !== null) {
      return false
    }
    set(control)
    if (holdKey !== undefined) {
      holdSend(holdKey, control)
    }
    triggerSelection()
    let accepted = false
    try {
      accepted = await send()
      return accepted
    } finally {
      if (holdKey !== undefined) {
        holdSend(holdKey, null)
      }
      if (!(accepted && options.holdAccepted)) {
        set(null)
      }
    }
  }
  return { pending: local ?? held, run }
}
