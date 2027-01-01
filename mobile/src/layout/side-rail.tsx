import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { useWindowDimensions } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useReservedRegions } from './reserved-regions'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../platform/keyboard/keyboard-occlusion'
import { createSideRailStore, type SideRailSlot, type SideRailStore } from './side-rail-claims'
import { SideRailOutlet } from './side-rail-outlet'
import {
  getSideRailStrip,
  hasTerminalDirectionPadSpace,
  sideRailStripAboveKeyboard,
  type SideRailStrip
} from './side-rail-strip'

const SideRailStoreContext = createContext<{
  directionPadAvailable: boolean
  store: SideRailStore
} | null>(null)

const SideRailStripContext = createContext<SideRailStrip | null>(null)

/**
 * Lets one screen draw controls in a side inset strip the screens are laid out clear of, such as
 * the iPhone Duo's status column. Sits outside `SideSafeArea`, which insets every screen out of it.
 */
export function SideRailProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createSideRailStore)
  const [keyboard, setKeyboard] = useState(0)
  const { width, height } = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const { occlusions, hasFoldDivision } = useReservedRegions()
  const unoccludedStrip = useMemo(
    () => getSideRailStrip({ windowWidth: width, windowHeight: height, insets, occlusions }),
    [width, height, insets, occlusions]
  )
  // Keyboard clipping changes what fits now, not this device's shortcut defaults.
  const directionPadAvailable =
    hasFoldDivision === true || hasTerminalDirectionPadSpace(unoccludedStrip)
  const storeValue = useMemo(
    () => ({ directionPadAvailable, store }),
    [directionPadAvailable, store]
  )
  const strip = useMemo(
    () => (unoccludedStrip ? sideRailStripAboveKeyboard(unoccludedStrip, keyboard) : null),
    [unoccludedStrip, keyboard]
  )
  // Keep one stable provider element around children so fold/rotation strip toggles never remount the navigator.
  return (
    <SideRailStoreContext.Provider value={storeValue}>
      <SideRailStripContext.Provider value={strip}>
        {unoccludedStrip !== null ? <SideRailKeyboardObserver onChange={setKeyboard} /> : null}
        <SideRailOutlet store={store} strip={strip} />
        {children}
      </SideRailStripContext.Provider>
    </SideRailStoreContext.Provider>
  )
}

// Subscribe to keyboard occlusion only when a side strip exists so portrait phones never re-render on keyboard events.
function SideRailKeyboardObserver({ onChange }: { onChange: (height: number) => void }) {
  useEffect(() => {
    onChange(Math.max(0, currentSoftKeyboardHeight()))
    const unsubscribe = subscribeSoftKeyboard(
      (height) => onChange(Math.max(0, height)),
      () => onChange(0)
    )
    return () => {
      unsubscribe()
      onChange(0)
    }
  }, [onChange])
  return null
}

/** The side strip this window has to draw in; null for a window without one. */
export function useSideRailStrip(): SideRailStrip | null {
  return useContext(SideRailStripContext)
}

export function useSideRailDirectionPadAvailable(): boolean {
  return useContext(SideRailStoreContext)?.directionPadAvailable ?? false
}

// The store outlives strip changes, which replace the strip context; re-registering on them would flash the rail.
function useSideRailStore(): SideRailStore | null {
  return useContext(SideRailStoreContext)?.store ?? null
}

/** Draws `node` in one slot of the side strip while this screen is mounted; null draws nothing. */
export function useSideRailContent(node: ReactNode | null, slot: SideRailSlot = 'keys'): void {
  const store = useSideRailStore()
  const [owner] = useState(() => Symbol('side-rail-owner'))
  useLayoutEffect(() => {
    if (node === null) {
      store?.hide(owner)
    } else {
      store?.show({ owner, slot, node })
    }
  }, [store, owner, slot, node])
  useLayoutEffect(() => () => store?.hide(owner), [store, owner])
}

/** Paints the whole strip in the screen's own colour while it is in front. */
export function useSideRailGround(color: string | null): void {
  const store = useSideRailStore()
  const [owner] = useState(() => Symbol('side-rail-ground'))
  useLayoutEffect(() => {
    if (color === null) {
      store?.hideGround(owner)
    } else {
      store?.showGround(owner, color)
    }
  }, [store, owner, color])
  useLayoutEffect(() => () => store?.hideGround(owner), [store, owner])
}

/** `useSideRailContent` for what a screen draws only sometimes. */
export function SideRail({ slot, children }: { slot: SideRailSlot; children: ReactNode }): null {
  useSideRailContent(children, slot)
  return null
}
