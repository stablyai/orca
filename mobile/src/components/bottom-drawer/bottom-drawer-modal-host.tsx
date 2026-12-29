import { useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { RouteModal } from '../../navigation/route-modal'
import {
  BottomDrawerModalHostContext,
  InsideBottomDrawerContext,
  useBottomDrawerModalHost,
  useBottomDrawerModalHostBackClaim
} from './bottom-drawer-modal-host-scope'
import { useNativeDrawerModalPresence } from './native-drawer-modal-presence'

type Props = {
  /** Omit to show the host while any drawer inside is requested, shown or closing. */
  visible?: boolean
  /** Omit to hand Back to the drawer that claimed it last. */
  onRequestClose?: () => void
  children: ReactNode
}

// Host swapping/stacked drawers in one native Modal ordered by zIndex: iOS cannot reliably dismiss/present in same beat or present over sibling modal.
export function BottomDrawerModalHost({ visible, onRequestClose, children }: Props) {
  const [holds, setHolds] = useState(0)
  const backClaims = useRef<(() => void)[]>([])
  const hold = useCallback(() => {
    let held = true
    setHolds((count) => count + 1)
    return () => {
      if (held) {
        held = false
        setHolds((count) => count - 1)
      }
    }
  }, [])
  const claimBack = useCallback((dismiss: () => void) => {
    const claim = () => dismiss()
    backClaims.current.push(claim)
    return () => {
      backClaims.current = backClaims.current.filter((entry) => entry !== claim)
    }
  }, [])
  const selfShowing = visible === undefined
  const shown = selfShowing ? holds > 0 : visible
  const scope = useMemo(
    () => ({ shown, hold: selfShowing ? hold : null, claimBack }),
    [shown, selfShowing, hold, claimBack]
  )
  const requestClose = onRequestClose ?? (() => backClaims.current.at(-1)?.())
  // A host inside another shares its Modal: iOS can't swap one for the next in the same beat.
  const outer = useBottomDrawerModalHost()
  const insideDrawer = useContext(InsideBottomDrawerContext)
  const insideHost = !selfShowing && !insideDrawer && outer?.shown === true
  useBottomDrawerModalHostBackClaim(insideHost && shown ? requestClose : null)
  useNativeDrawerModalPresence(shown && !insideHost)
  const content = (
    <BottomDrawerModalHostContext.Provider value={scope}>
      {children}
    </BottomDrawerModalHostContext.Provider>
  )

  if (!shown) {
    // Keep hidden self-showing drawers mounted so requests can raise host; remount inside Modal is safe before they show content.
    return selfShowing ? content : null
  }
  if (insideHost) {
    return content
  }
  return (
    <RouteModal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={requestClose}
    >
      {content}
    </RouteModal>
  )
}
