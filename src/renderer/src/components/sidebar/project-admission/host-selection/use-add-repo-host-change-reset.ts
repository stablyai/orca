import { useEffect, useRef } from 'react'

/** `settled` when only the selection settled (e.g. a pending host came up), not a new host choice. */
export type HostScopedReset = {
  settled: boolean
  /** The chosen host dropped out, or is back: a path typed for it still belongs to it. */
  keepsHost: boolean
}

export function useAddRepoHostChangeReset({
  isOpen,
  selectedHostId,
  requestedHostId,
  onResetClosed,
  onResetHostScopedState
}: {
  isOpen: boolean
  selectedHostId: string | null
  requestedHostId: string
  onResetClosed: () => void
  onResetHostScopedState: (change: HostScopedReset) => void
}) {
  const wasOpenRef = useRef(isOpen)
  const previousSelectedHostIdRef = useRef(selectedHostId)
  const lastHostIdRef = useRef(selectedHostId)
  const previousRequestedHostIdRef = useRef(requestedHostId)

  useEffect(() => {
    if (!isOpen) {
      wasOpenRef.current = false
      previousSelectedHostIdRef.current = selectedHostId
      onResetClosed()
    }
  }, [isOpen, onResetClosed, selectedHostId])

  useEffect(() => {
    // Tracked on every change: a choice that left the selection alone must not mark a later settle as one.
    const requestedChanged = previousRequestedHostIdRef.current !== requestedHostId
    previousRequestedHostIdRef.current = requestedHostId
    if (!isOpen) {
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      previousSelectedHostIdRef.current = selectedHostId
      lastHostIdRef.current = selectedHostId
      return
    }
    // Another choice while the chosen host is out also drops the path kept for it.
    const leavesKeptHost = requestedChanged && lastHostIdRef.current !== selectedHostId
    if (previousSelectedHostIdRef.current === selectedHostId && !leavesKeptHost) {
      return
    }
    const keepsHost =
      !requestedChanged && (selectedHostId === null || selectedHostId === lastHostIdRef.current)
    if (!keepsHost) {
      lastHostIdRef.current = selectedHostId
    }
    // Clear host-scoped paths and pending defaults before switching targets can submit them.
    previousSelectedHostIdRef.current = selectedHostId
    onResetHostScopedState({ settled: !requestedChanged, keepsHost })
  }, [isOpen, onResetHostScopedState, requestedHostId, selectedHostId])
}
