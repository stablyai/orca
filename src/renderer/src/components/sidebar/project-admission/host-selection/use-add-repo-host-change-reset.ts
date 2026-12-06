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
    if (!isOpen) {
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      previousSelectedHostIdRef.current = selectedHostId
      previousRequestedHostIdRef.current = requestedHostId
      return
    }
    if (previousSelectedHostIdRef.current === selectedHostId) {
      return
    }
    // Clear host-scoped paths and pending defaults before switching targets can submit them.
    previousSelectedHostIdRef.current = selectedHostId
    const settled = previousRequestedHostIdRef.current === requestedHostId
    previousRequestedHostIdRef.current = requestedHostId
    onResetHostScopedState({ settled })
  }, [isOpen, onResetHostScopedState, requestedHostId, selectedHostId])
}
