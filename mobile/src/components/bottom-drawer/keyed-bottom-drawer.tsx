import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import { MountedBottomDrawer, type MountedBottomDrawerProps } from './mounted-bottom-drawer'
import {
  InsideBottomDrawerContext,
  useBottomDrawerModalHost
} from './bottom-drawer-modal-host-scope'
import { SheetPageBarContext, SheetPageScrollContext } from '../nav-bar/sheet-page-scroll'
import { SheetContentSwap } from './sheet-content-swap'

// Own one Modal and swap only after prior unmount commit: iOS rejects second presentation even mid-close.

type Props<T> = Omit<MountedBottomDrawerProps, 'visible' | 'onClose' | 'onHidden' | 'children'> & {
  /** The sheet the screen wants shown, or null for none. */
  sheet: T | null
  /** Sheets with the same key are one presentation: new content refreshes it in place. */
  sheetKey: (sheet: T) => string
  onClose: (presented: T) => void
  /** Runs once a sheet's Modal has unmounted, in the commit after it left the tree. */
  onAfterClose?: (closed: T) => void
  children: (presented: T) => ReactNode
}

type Presentation<T> = {
  presented: T | null
  /** The presented sheet is animating closed. */
  closing: boolean
  /** Just unmounted; nothing may present until a commit without its Modal has landed. */
  released: T | null
  /** Identifies one mounted Modal so a hide from an earlier one cannot close a later one. */
  epoch: number
}

export function KeyedBottomDrawer<T>({
  sheet,
  sheetKey,
  onClose,
  onAfterClose,
  onLeave,
  children,
  ...drawerProps
}: Props<T>) {
  const [state, setState] = useState<Presentation<T>>(() => ({
    presented: sheet,
    closing: false,
    released: null,
    epoch: 0
  }))
  const host = useBottomDrawerModalHost()
  // A native Modal, or one other sheets share, holds the focus until this sheet has gone.
  const leavesOnceGone = Platform.OS !== 'web' || host !== null
  const onGoneRef = useRef<(closed: T) => void>(undefined)
  useEffect(() => {
    onGoneRef.current = (closed) => {
      if (leavesOnceGone) {
        onLeave?.()
      }
      onAfterClose?.(closed)
    }
  }, [onAfterClose, onLeave, leavesOnceGone])

  const next = followRequest(state, sheet, sheetKey)
  // Why: present in the same render as the request so opening does not add a blank commit.
  if (next !== state) {
    setState(next)
  }

  const { epoch, released } = next
  const handleHidden = useCallback(() => {
    // Why: a hide that finished before a reopen re-showed this sheet must not unmount it.
    setState((current) =>
      current.epoch === epoch && current.closing
        ? { presented: null, closing: false, released: current.presented, epoch: epoch + 1 }
        : current
    )
  }, [epoch])

  useEffect(() => {
    if (released === null) {
      return
    }
    onGoneRef.current?.(released)
    setState((current) =>
      current.released === released ? { ...current, released: null } : current
    )
  }, [released])

  const holdHost = host?.hold
  // Why: a self-showing host stays up from the request until this sheet's close has landed.
  const wantsHost = sheet !== null || next.presented !== null || next.released !== null
  useLayoutEffect(() => (holdHost && wantsHost ? holdHost() : undefined), [holdHost, wantsHost])

  const { presented, closing } = next
  const live = presented === null || closing ? null : children(presented)
  // A closing sheet leaves as it was: its parent has often cleared what the children draw.
  const shown = useRef(live)
  useLayoutEffect(() => {
    if (presented !== null && !closing) {
      shown.current = live
    }
  })
  if (presented === null || host?.shown === false) {
    return null
  }
  // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
  const content = closing ? shown.current : live
  return (
    <MountedBottomDrawer
      {...drawerProps}
      visible={!closing}
      onClose={() => onClose(presented)}
      onHidden={handleHidden}
      onLeave={leavesOnceGone ? undefined : onLeave}
    >
      <SheetPageScrollContext.Provider value={null}>
        <SheetPageBarContext.Provider value={null}>
          <InsideBottomDrawerContext.Provider value>
            {drawerProps.contentScrollable === false ? (
              content
            ) : (
              <SheetContentSwap>{content}</SheetContentSwap>
            )}
          </InsideBottomDrawerContext.Provider>
        </SheetPageBarContext.Provider>
      </SheetPageScrollContext.Provider>
    </MountedBottomDrawer>
  )
}

function followRequest<T>(
  state: Presentation<T>,
  sheet: T | null,
  sheetKey: (sheet: T) => string
): Presentation<T> {
  const { presented } = state
  if (presented === null) {
    return sheet !== null && state.released === null
      ? { ...state, presented: sheet, closing: false }
      : state
  }
  if (sheet !== null && sheetKey(sheet) === sheetKey(presented)) {
    return sheet !== presented || state.closing
      ? { ...state, presented: sheet, closing: false }
      : state
  }
  return state.closing ? state : { ...state, closing: true }
}
