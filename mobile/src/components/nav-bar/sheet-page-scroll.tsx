import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject
} from 'react'
import {
  Keyboard,
  ScrollView,
  View,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'

/** One scroll view whose pages swap in place: each new page header starts it at the top. Drawers reset it. */
export const SheetPageScrollContext = createContext<RefObject<ScrollViewInstance | null> | null>(
  null
)

/** The scroll view a pager's pages share, in a sheet or a page area, for keeping each at its own place. */
export type PagerScroll = {
  offset: { value: number }
  scrollTo: (y: number) => void
  /** Lets what is taller than the scroll view show past its end, in a sheet still easing down to it. */
  setOverflows?: (overflows: boolean) => void
}
export const PagerScrollContext = createContext<PagerScroll | null>(null)

/** As tall as a content-sized sheet may be, and a hold on its own scroll and content drag. */
type SheetFill = { height: number; hold: () => () => void }
export const SheetFillContext = createContext<SheetFill | null>(null)

/** A page of a content-sized sheet that fills it and scrolls its own list; the sheet eases to it and back. */
export function SheetFillPage({ children }: { children: ReactNode }) {
  const fill = useContext(SheetFillContext)
  const hold = fill?.hold
  useLayoutEffect(() => {
    // The field left under it keeps the keyboard up otherwise.
    Keyboard.dismiss()
    return hold?.()
  }, [hold])
  return <View style={{ height: fill?.height }}>{children}</View>
}

export function useSheetPageTop(title: string): void {
  const scroll = useContext(SheetPageScrollContext)
  useLayoutEffect(() => {
    scroll?.current?.scrollTo({ y: 0, animated: false })
  }, [scroll, title])
}

/** A bar the current page pins under that scroll view, e.g. its BottomSearchBar. */
type SheetPageFooterSlot = {
  get: () => ReactNode
  set: (node: ReactNode) => void
  subscribe: (listener: () => void) => () => void
}

function createSheetPageFooterSlot(): SheetPageFooterSlot {
  let node: ReactNode = null
  const listeners = createListenerSet()
  return {
    get: () => node,
    set: (next) => {
      node = next
      listeners.notify()
    },
    subscribe: listeners.subscribe
  }
}

const SheetPageFooterContext = createContext<SheetPageFooterSlot | null>(null)

// Drawn after the scroll view; only it re-renders as the page's bar changes.
function SheetPageFooter({ slot }: { slot: SheetPageFooterSlot }): ReactNode {
  return useSyncExternalStore(slot.subscribe, slot.get, slot.get)
}

/** Pins `node` under the sheet's scroll view while this page shows. */
export function useSheetPageFooter(node: ReactNode): void {
  const slot = useContext(SheetPageFooterContext)
  useLayoutEffect(() => {
    slot?.set(node)
  })
  useLayoutEffect(() => () => slot?.set(null), [slot])
}

/** A page under another one leaves the scroll view and the bar pinned under it to the page in front. */
export function CoveredSheetPage({ covered, children }: { covered: boolean; children: ReactNode }) {
  const scroll = useContext(SheetPageScrollContext)
  const footer = useContext(SheetPageFooterContext)
  const pager = useContext(PagerScrollContext)
  return (
    <SheetPageScrollContext.Provider value={covered ? null : scroll}>
      <SheetPageFooterContext.Provider value={covered ? null : footer}>
        <PagerScrollContext.Provider value={covered ? null : pager}>
          {children}
        </PagerScrollContext.Provider>
      </SheetPageFooterContext.Provider>
    </SheetPageScrollContext.Provider>
  )
}

/** A drawer's page area: the scroll view its pages swap in, and under it the bar the shown page pins. */
export function SheetPageScroll({
  style,
  inset = 0,
  children
}: {
  style: StyleProp<ViewStyle>
  /** Side margin inside the scroll view, where a page can slide over it. */
  inset?: number
  children: ReactNode
}) {
  const scroll = useRef<ScrollViewInstance>(null)
  const [footer] = useState(createSheetPageFooterSlot)
  const [pager] = useState<PagerScroll>(() => {
    const offset = { value: 0 }
    return {
      offset,
      scrollTo: (y) => scroll.current?.scrollTo({ y, animated: false })
    }
  })
  return (
    <>
      <ScrollView
        ref={scroll}
        style={style}
        contentContainerStyle={{ paddingHorizontal: inset }}
        onScroll={(event) => {
          pager.offset.value = event.nativeEvent.contentOffset.y
        }}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        // A search page's first tap on a result selects it, not just closes the keyboard.
        keyboardShouldPersistTaps="handled"
      >
        <SheetPageScrollContext.Provider value={scroll}>
          <SheetPageFooterContext.Provider value={footer}>
            <PagerScrollContext.Provider value={pager}>{children}</PagerScrollContext.Provider>
          </SheetPageFooterContext.Provider>
        </SheetPageScrollContext.Provider>
      </ScrollView>
      <View style={{ marginHorizontal: inset }}>
        <SheetPageFooter slot={footer} />
      </View>
    </>
  )
}
