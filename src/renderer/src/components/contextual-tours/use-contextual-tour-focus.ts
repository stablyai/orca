import { returnFocusAfterCancel } from '@/components/dismiss/use-cancelled-dialog-focus'
import { isFloatingWorkspaceInUse } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { hasContextualTourActionStep } from '#shared/feature-education/contextual-tours/contextual-tour-action-steps'
import { useEffect, useRef, type RefObject } from 'react'
import {
  getContextualTour,
  type ContextualTourId
} from '#shared/feature-education/contextual-tours/contextual-tours'
import { getContextualTourFocusableElements } from './ContextualTourOverlaySurface'

// Moves focus into a newly shown tour step and gives it back when the tour ends.
export function useContextualTourFocus({
  activeTourId,
  activeStepIndex,
  rendered,
  panelRef
}: {
  activeTourId: ContextualTourId | null
  activeStepIndex: number
  rendered: boolean
  panelRef: RefObject<HTMLElement | null>
}): void {
  const previousFocusRef = useRef<HTMLElement | null>(null)
  const focusedStepRef = useRef<string | null>(null)

  useEffect(() => {
    if (!activeTourId || !rendered) {
      return
    }
    const focusKey = `${activeTourId}:${activeStepIndex}`
    if (focusedStepRef.current === focusKey) {
      return
    }
    const firstStepOfActivation = focusedStepRef.current === null
    focusedStepRef.current = focusKey
    const tour = getContextualTour(activeTourId)
    const currentFocus = document.activeElement
    const focusWasInCallout =
      currentFocus === document.body || !!panelRef.current?.contains(currentFocus)
    const actionTour = hasContextualTourActionStep(tour)
    if (
      !focusWasInCallout &&
      currentFocus instanceof HTMLElement &&
      (tour.preserveFocus || (!actionTour && !previousFocusRef.current))
    ) {
      previousFocusRef.current = currentFocus
    }
    // Passive announcements and action tours must not redirect ongoing typing.
    if ((tour.preserveFocus || actionTour) && (firstStepOfActivation || !focusWasInCallout)) {
      return
    }

    const timeout = window.setTimeout(() => {
      const panel = panelRef.current
      if (
        !panel ||
        (tour.preserveFocus &&
          document.activeElement !== document.body &&
          document.activeElement !== currentFocus) ||
        hasVisibleOverlay({ ignoreContaining: panel })
      ) {
        return
      }
      const firstFocusable = getContextualTourFocusableElements(panel)[0]
      ;(firstFocusable ?? panel)?.focus({ preventScroll: true })
    }, 0)
    return () => window.clearTimeout(timeout)
  }, [activeStepIndex, activeTourId, panelRef, rendered])

  // Ending a tour unmounts it, so there is no later render to do this in.
  useEffect(
    () => () => {
      const previousFocus = previousFocusRef.current
      previousFocusRef.current = null
      if (
        focusedStepRef.current !== null &&
        document.activeElement === document.body &&
        !hasVisibleOverlay({ ignoreContaining: previousFocus ?? [], ignoreDismissed: true })
      ) {
        // An action tour remembers no field, as the user can be at work in another pane by now.
        returnFocusAfterCancel(previousFocus, isFloatingWorkspaceInUse())
      }
      focusedStepRef.current = null
    },
    []
  )
}
