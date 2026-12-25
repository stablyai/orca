import { useEffect } from 'react'

// Match the shared open state before checking the modal slots on each locked frame.
const ACTIVE_RADIX_MODAL_SELECTOR =
  ':is([data-slot="dialog-content"],[data-slot="dialog-overlay"],[data-slot="command-dialog-content"],[data-slot="sheet-content"],[data-slot="sheet-overlay"],[data-slot="select-content"],[data-slot="dropdown-menu-content"][data-modal="true"])[data-state="open"]'

function hasActiveRadixModal(): boolean {
  return document.querySelector(ACTIVE_RADIX_MODAL_SELECTOR) !== null
}

function clearStaleBodyPointerEvents(): void {
  if (document.body.style.pointerEvents !== 'none' || hasActiveRadixModal()) {
    return
  }
  document.body.style.pointerEvents = ''
}

function attachRadixBodyPointerEventsRecovery(): () => void {
  let frameId: number | null = null
  let observingPortals = false

  const scheduleRecovery = (): void => {
    if (frameId !== null) {
      return
    }
    frameId = requestAnimationFrame(() => {
      frameId = null
      clearStaleBodyPointerEvents()
      syncPortalObserver()
    })
  }

  const portalObserver = new MutationObserver(scheduleRecovery)

  const syncPortalObserver = (): void => {
    const bodyLocked = document.body.style.pointerEvents === 'none'
    if (bodyLocked && !observingPortals) {
      observingPortals = true
      // Only watch subtree portal removals while Radix actually holds a body pointer-events lock.
      portalObserver.observe(document.body, {
        childList: true,
        subtree: true
      })
    } else if (!bodyLocked && observingPortals) {
      observingPortals = false
      portalObserver.disconnect()
    }
  }

  const onBodyStyleMutation = (): void => {
    syncPortalObserver()
    if (document.body.style.pointerEvents === 'none') {
      scheduleRecovery()
    }
  }

  onBodyStyleMutation()

  const bodyStyleObserver = new MutationObserver(onBodyStyleMutation)
  bodyStyleObserver.observe(document.body, {
    attributes: true,
    attributeFilter: ['style']
  })

  return () => {
    bodyStyleObserver.disconnect()
    portalObserver.disconnect()
    if (frameId !== null) {
      cancelAnimationFrame(frameId)
    }
  }
}

export function useRadixBodyPointerEventsRecovery(): void {
  useEffect(() => attachRadixBodyPointerEventsRecovery(), [])
}
