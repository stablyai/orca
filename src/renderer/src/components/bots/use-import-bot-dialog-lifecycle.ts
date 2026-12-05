import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export function useImportBotDialogLifecycle({
  open,
  hostId,
  showingSources,
  reset,
  onOpenChange
}: {
  open: boolean
  hostId: ExecutionHostId
  showingSources: boolean
  reset: () => void
  onOpenChange: (open: boolean) => void
}) {
  const nameInput = useRef<HTMLInputElement>(null)
  const sourceListOwnedFocus = useRef(false)
  const resetComplete = useRef(!open)

  const sourceListRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) {
      return
    }
    return () => {
      sourceListOwnedFocus.current = node.contains(node.ownerDocument.activeElement)
    }
  }, [])

  useLayoutEffect(() => {
    // A host change can remove the focused list before the new computer's read returns.
    const name = nameInput.current
    if (open && name && sourceListOwnedFocus.current) {
      const { activeElement, body } = name.ownerDocument
      if (activeElement === body || !activeElement?.isConnected) {
        name.focus()
      }
    }
    sourceListOwnedFocus.current = false
  }, [open, hostId, showingSources])

  function resetOnce(): void {
    if (!resetComplete.current) {
      resetComplete.current = true
      reset()
    }
  }
  const resetOnExternalClose = useEffectEvent(resetOnce)
  useEffect(() => {
    if (open) {
      resetComplete.current = false
    } else {
      resetOnExternalClose()
    }
  }, [open])

  return {
    nameInput,
    sourceListRef,
    close: (): void => {
      resetOnce()
      onOpenChange(false)
    }
  }
}
