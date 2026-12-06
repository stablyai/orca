import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { LayoutChangeEvent, ScrollViewInstance } from 'react-native'
import { NavBar, NavBarTitleButton } from '../../components/nav-bar/NavBar'
import { useCollapsingTitle } from '../../components/nav-bar/PageTitle'
import { Bar, LargeTitle } from '../../ui/components/Bar'
import { View } from '../../ui/primitives'
import { MobileHomeTabComputerLine, type HomeTabComputer } from './MobileHomeTabComputer'

export type MobileHomeTabTitleState = ReturnType<typeof useMobileHomeTabTitle>

// Whether the page title has slid under the bar; only the bar reads it, so a fold never redraws the list.
function createFoldStore() {
  let folded = false
  const listeners = new Set<() => void>()
  return {
    get: () => folded,
    set(next: boolean) {
      if (next !== folded) {
        folded = next
        for (const listener of listeners) {
          listener()
        }
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

/** A Home tab's fold, as a computer's page: its list's title slides under the bar and the bar's title fades in. */
export function useMobileHomeTabTitle(options: { refreshable?: boolean } = {}) {
  const scrollRef = useRef<ScrollViewInstance | null>(null)
  const titleHeight = useRef(0)
  const [fold] = useState(createFoldStore)
  const scrollTo = useCallback(
    (offset: number) => scrollRef.current?.scrollTo({ y: offset, animated: true }),
    []
  )
  const onOffset = useCallback(
    (offset: number) => fold.set(titleHeight.current > 0 && offset > titleHeight.current / 2),
    [fold]
  )
  const collapsing = useCollapsingTitle(scrollTo, { onOffset, refreshable: options.refreshable })
  const { reset, onTitleLayout: measureTitle } = collapsing
  const ref = useCallback(
    (node: ScrollViewInstance | null) => {
      scrollRef.current = node
      // An empty state replaced the list, so nothing sits under the bar any more.
      if (!node) {
        reset()
        fold.set(false)
      }
    },
    [fold, reset]
  )
  const onTitleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      measureTitle(event)
      titleHeight.current = event.nativeEvent.layout.height
    },
    [measureTitle]
  )
  return {
    collapsing,
    fold,
    onTitleLayout,
    scrollProps: {
      ref,
      onScroll: collapsing.onScroll,
      scrollEventThrottle: 16,
      ...collapsing.touchHandlers
    }
  }
}

/** A Home tab's bar: no back, its buttons trailing, and its title once the page title has scrolled under. */
export function MobileHomeTabHeader(props: {
  title: string
  tabTitle: MobileHomeTabTitleState
  /** At most two IconButtons. */
  trailing?: ReactNode
  computer?: HomeTabComputer | null
}) {
  const { tabTitle, computer } = props
  if (!computer) {
    return (
      <Bar
        title={props.title}
        trailing={props.trailing}
        titleOpacity={tabTitle.collapsing.barTitleOpacity}
        hairline={tabTitle.collapsing.barDividerOpacity}
      />
    )
  }
  return <HomeTabComputerBar {...props} computer={computer} />
}

// Paper's Bar has no subtitle: a tab that shows one computer keeps the bar whose folded title names
// it and opens the picker.
function HomeTabComputerBar(props: {
  title: string
  tabTitle: MobileHomeTabTitleState
  trailing?: ReactNode
  computer: HomeTabComputer
}) {
  const { tabTitle, computer } = props
  // Only a folded bar takes touches on its title: unfolded, the page title's own line is the picker.
  const folded = useSyncExternalStore(tabTitle.fold.subscribe, tabTitle.fold.get)
  return (
    <NavBar
      title={props.title}
      subtitle={computer.label}
      center={
        computer.choose ? (
          <View
            className="max-w-full"
            pointerEvents={folded ? 'auto' : 'none'}
            accessibilityElementsHidden={!folded}
            importantForAccessibility={folded ? 'auto' : 'no-hide-descendants'}
          >
            <NavBarTitleButton
              title={props.title}
              subtitle={computer.label}
              onPress={computer.choose}
              accessibilityLabel={computer.accessibilityLabel}
            />
          </View>
        ) : undefined
      }
      trailing={props.trailing}
      titleOpacity={tabTitle.collapsing.barTitleOpacity}
      dividerOpacity={tabTitle.collapsing.barDividerOpacity}
    />
  )
}

/** The tab's large title at the top of its list, or above an empty state; the computer it shows under it. */
export function MobileHomeTabTitle(props: {
  title: string
  tabTitle: MobileHomeTabTitleState
  computer?: HomeTabComputer | null
}) {
  return (
    <>
      <LargeTitle title={props.title} onLayout={props.tabTitle.onTitleLayout} />
      {props.computer ? (
        <View className="flex-row px-4 pb-2">
          <MobileHomeTabComputerLine computer={props.computer} />
        </View>
      ) : null}
    </>
  )
}
