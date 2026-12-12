import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useReservedRegions } from './reserved-regions'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../platform/keyboard/keyboard-occlusion'
import {
  getSideRailStrip,
  hasTerminalDirectionPadSpace,
  sideRailStripAboveKeyboard,
  type SideRailStrip
} from './side-rail-strip'

/** One screen's claim on the strip; each screen holds its own. */
type SideRailOwner = symbol

type RailContent = { owner: SideRailOwner; node: ReactNode }

function createRailStore() {
  let content: RailContent | null = null
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }
  return {
    read: () => content,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    show: (owner: SideRailOwner, node: ReactNode) => {
      content = { owner, node }
      notify()
    },
    // Only the screen that showed it takes it down, so a screen leaving never hides its successor's.
    hide: (owner: SideRailOwner) => {
      if (content?.owner === owner) {
        content = null
        notify()
      }
    }
  }
}

type RailStore = ReturnType<typeof createRailStore>

const SideRailStoreContext = createContext<{
  available: boolean
  directionPadAvailable: boolean
  store: RailStore
} | null>(null)

const SideRailStripContext = createContext<SideRailStrip | null>(null)

/**
 * Lets one screen draw controls in a side inset strip the screens are laid out clear of, such as
 * the iPhone Duo's status column. Sits outside `SideSafeArea`, which insets every screen out of it.
 */
export function SideRailProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createRailStore)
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
  const available = unoccludedStrip !== null
  const storeValue = useMemo(
    () => ({ available, directionPadAvailable, store }),
    [available, directionPadAvailable, store]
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
        {children}
        <SideRailOutlet />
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

function SideRailOutlet() {
  const store = useContext(SideRailStoreContext)?.store
  const strip = useContext(SideRailStripContext)
  const content = useSyncExternalStore(
    store?.subscribe ?? (() => () => undefined),
    () => store?.read() ?? null
  )
  if (!strip || !content) {
    return null
  }
  return (
    <View
      style={[
        styles.outlet,
        { width: strip.width, top: strip.top, bottom: strip.bottom },
        strip.side === 'right' ? { right: 0 } : { left: 0 }
      ]}
    >
      {content.node}
    </View>
  )
}

/** The side strip this window has to draw in; null for a window without one. */
export function useSideRailStrip(): SideRailStrip | null {
  return useContext(SideRailStripContext)
}

export function useSideRailDirectionPadAvailable(): boolean {
  return useContext(SideRailStoreContext)?.directionPadAvailable ?? false
}

export function useSideRailAvailable(): boolean {
  return useContext(SideRailStoreContext)?.available ?? false
}

/** Draws `node` in the side strip while this screen is mounted; null draws nothing. */
export function useSideRailContent(node: ReactNode | null): void {
  // The store outlives strip changes, which replace the strip context; re-registering on them would flash the rail.
  const store = useContext(SideRailStoreContext)?.store
  const [owner] = useState(() => Symbol('side-rail-owner'))
  useEffect(() => {
    if (!store || node === null) {
      return
    }
    store.show(owner, node)
    return () => store.hide(owner)
  }, [store, owner, node])
}

const styles = StyleSheet.create({
  outlet: { position: 'absolute' }
})
