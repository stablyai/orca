import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject
} from 'react'
import {
  Animated,
  Keyboard,
  Platform,
  ScrollView,
  View,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../list/SearchScroll'
import { navBarDividerOpacity } from './NavBar'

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
  /** While a bar stays at the top of the scroll view, which then draws the fade under itself. */
  holdTop?: () => () => void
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

/** Keeps a page's SheetHeader, and so its Back, at the top of that scroll view over what scrolls under it. */
type SheetPageBar = {
  inset: number
  dividerOpacity: Animated.AnimatedInterpolation<number>
  /** In a sheet sized to its content, which is glass; one as tall as the screen is solid. */
  onGlass?: boolean
}
export const SheetPageBarContext = createContext<SheetPageBar | null>(null)

export function useSheetPageTop(title: string): void {
  const scroll = useContext(SheetPageScrollContext)
  useLayoutEffect(() => {
    scroll?.current?.scrollTo({ y: 0, animated: false })
  }, [scroll, title])
}

/** For a page with a search: its matches start at the top of the sheet. */
export function SheetPageSearchScroll({ query }: { query: string }) {
  const scroll = useContext(SheetPageScrollContext)
  return scroll ? <SearchScroll query={query} list={scroll} /> : null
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

// What a screen reader or the keyboard moves to stops below the page's bar, not under it. Room for the
// tallest one, whose title and subtitle sit above its actions on a narrow phone.
const BELOW_BAR: StyleProp<ViewStyle & { scrollPaddingTop?: number }> = Platform.select({
  web: { scrollPaddingTop: 100 }
})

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
  const [scrollY] = useState(() => new Animated.Value(0))
  const bar = useMemo(
    () => ({ inset, dividerOpacity: navBarDividerOpacity(scrollY) }),
    [inset, scrollY]
  )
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
        style={[style, BELOW_BAR]}
        contentContainerStyle={{ paddingHorizontal: inset }}
        onScroll={(event) => {
          pager.offset.value = event.nativeEvent.contentOffset.y
          scrollY.setValue(event.nativeEvent.contentOffset.y)
        }}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
        // A search page's first tap on a result selects it, not just closes the keyboard.
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard()}
      >
        <SheetPageScrollContext.Provider value={scroll}>
          <SheetPageFooterContext.Provider value={footer}>
            <PagerScrollContext.Provider value={pager}>
              <SheetPageBarContext.Provider value={bar}>{children}</SheetPageBarContext.Provider>
            </PagerScrollContext.Provider>
          </SheetPageFooterContext.Provider>
        </SheetPageScrollContext.Provider>
      </ScrollView>
      <View style={{ marginHorizontal: inset }}>
        <SheetPageFooter slot={footer} />
      </View>
    </>
  )
}
