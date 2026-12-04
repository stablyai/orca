import { useCallback, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native'
import { NavBar, NavBarTitleButton } from '../../components/nav-bar/NavBar'
import { PageTitle, useCollapsingTitle } from '../../components/nav-bar/PageTitle'
import { MobileHomeTabComputerLine, type HomeTabComputer } from './MobileHomeTabComputer'

export type MobileHomeTabTitleState = ReturnType<typeof useMobileHomeTabTitle>

// ScrollView exposes scrollTo; FlatList exposes scrollToOffset; SectionList scrolls through its responder.
type ScrollableListRef = {
  scrollTo?: (options: { y?: number; animated?: boolean }) => void
  scrollToOffset?: (options: { offset: number; animated?: boolean }) => void
  getScrollResponder?: () =>
    | { scrollTo(options: { y: number; animated: boolean }): void }
    | null
    | undefined
}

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
  const scrollRef = useRef<ScrollableListRef | null>(null)
  const titleHeight = useRef(0)
  const [fold] = useState(createFoldStore)
  const scrollTo = useCallback((offset: number) => {
    const node = scrollRef.current
    if (!node) {
      return
    }
    if (typeof node.scrollToOffset === 'function') {
      node.scrollToOffset({ offset, animated: true })
    } else if (typeof node.scrollTo === 'function') {
      node.scrollTo({ y: offset, animated: true })
    } else {
      node.getScrollResponder?.()?.scrollTo({ y: offset, animated: true })
    }
  }, [])
  const onOffset = useCallback(
    (offset: number) => fold.set(titleHeight.current > 0 && offset > titleHeight.current / 2),
    [fold]
  )
  const collapsing = useCollapsingTitle(scrollTo, { onOffset, refreshable: options.refreshable })
  const { reset, onTitleLayout: measureTitle } = collapsing
  const ref = useCallback(
    (node: ScrollableListRef | null) => {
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
  /** At most two NavBarButtons. */
  trailing?: ReactNode
  computer?: HomeTabComputer | null
}) {
  const { tabTitle, computer } = props
  // Only a folded bar takes touches on its title: unfolded, the page title's own line is the picker.
  const folded = useSyncExternalStore(tabTitle.fold.subscribe, tabTitle.fold.get)
  return (
    <NavBar
      grouped
      title={props.title}
      subtitle={computer ? computer.label : undefined}
      center={
        computer?.choose ? (
          <View
            style={styles.centerButton}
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

/** The tab's 24 pt title at the top of its list, or above an empty state; the computer it shows under it. */
export function MobileHomeTabTitle(props: {
  title: string
  tabTitle: MobileHomeTabTitleState
  computer?: HomeTabComputer | null
}) {
  return (
    <PageTitle
      title={props.title}
      subtitle={
        props.computer ? <MobileHomeTabComputerLine computer={props.computer} /> : undefined
      }
      onLayout={props.tabTitle.onTitleLayout}
    />
  )
}

const styles = StyleSheet.create({ centerButton: { maxWidth: '100%' } })
