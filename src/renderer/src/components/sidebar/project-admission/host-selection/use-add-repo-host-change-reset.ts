import { useEffect, useRef } from 'react'

/** `settled` when only the selection settled (e.g. a pending host came up), not a new host choice. */
export type HostScopedReset = { settled: boolean }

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
      return
    }
    if (previousSelectedHostIdRef.current === selectedHostId) {
      return
    }
    // The chosen host dropped out: what was entered for it stays, and is still there when it returns.
    if (selectedHostId === null && !requestedChanged) {
      return
    }
    // Clear host-scoped paths and pending defaults before switching targets can submit them.
    previousSelectedHostIdRef.current = selectedHostId
    onResetHostScopedState({ settled: !requestedChanged })
  }, [isOpen, onResetHostScopedState, requestedHostId, selectedHostId])
}
