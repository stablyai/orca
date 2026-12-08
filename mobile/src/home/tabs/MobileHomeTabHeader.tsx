import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import { StyleSheet, View, type LayoutChangeEvent, type ScrollViewInstance } from 'react-native'
import { LoadingSpinner } from '../../components/feedback/LoadingSpinner'
import { NativeMenu } from '../../components/menu/NativeMenu'
import { NavBar, NavBarTitleButton } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PageTitle, useCollapsingTitle } from '../../components/nav-bar/PageTitle'
import { NATIVE_SCREEN_HEADER, ScreenHeader } from '../../components/nav-bar/ScreenHeader'
import { isMenuAction, type ScreenHeaderSearch } from '../../components/nav-bar/screen-header-props'
import type { HomeTabHeaderProps } from './home-tab-header-props'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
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
    // The native header folds its large title itself, from the list's insets.
    scrollProps: NATIVE_SCREEN_HEADER
      ? {
          ref,
          contentInsetAdjustmentBehavior: 'automatic' as const,
          // The header's search keyboard would otherwise cover the list's end.
          automaticallyAdjustKeyboardInsets: true
        }
      : {
          ref,
          onScroll: collapsing.onScroll,
          scrollEventThrottle: 16,
          ...collapsing.touchHandlers
        }
  }
}

type MobileHomeTabHeaderProps = HomeTabHeaderProps & {
  tabTitle: MobileHomeTabTitleState
  computer?: HomeTabComputer | null
  /** Native only: the drawn path keeps its bottom search bar. */
  search?: ScreenHeaderSearch
}

/** A Home tab's bar: the native header's large title on phones, the drawn folding bar on web. */
export function MobileHomeTabHeader(props: MobileHomeTabHeaderProps) {
  return NATIVE_SCREEN_HEADER ? (
    <MobileHomeTabNativeHeader {...props} />
  ) : (
    <MobileHomeTabDrawnHeader {...props} />
  )
}

function MobileHomeTabNativeHeader({ title, actions, computer, search }: MobileHomeTabHeaderProps) {
  return (
    <ScreenHeader
      title={title}
      largeTitle
      subtitle={computer ? { text: computer.label } : undefined}
      onTitlePress={computer?.choose ?? undefined}
      search={search}
      // The bar can't spin a glyph, so a refresh in flight disables its button instead.
      actions={actions.map((action) =>
        !isMenuAction(action) && action.spinning ? { ...action, disabled: true } : action
      )}
    />
  )
}

/** No back, its buttons trailing, and its title once the page title has scrolled under. */
function MobileHomeTabDrawnHeader(props: MobileHomeTabHeaderProps) {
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
      trailing={props.actions.map((action) =>
        isMenuAction(action) ? (
          <NativeMenu key={action.id} groups={action.menu} testID={action.testID}>
            {(openMenu) => (
              <NavBarButton
                icon={action.icon}
                accessibilityLabel={action.label}
                onPress={openMenu}
              />
            )}
          </NativeMenu>
        ) : (
          <NavBarButton
            key={action.id}
            icon={action.spinning ? HeaderSpinner : action.icon}
            accessibilityLabel={action.label}
            disabled={action.disabled}
            busy={action.spinning}
            active={action.active}
            onPress={action.onPress}
          />
        )
      )}
      titleOpacity={tabTitle.collapsing.barTitleOpacity}
      dividerOpacity={tabTitle.collapsing.barDividerOpacity}
    />
  )
}

function HeaderSpinner({ size, color }: { size?: number; color?: string }) {
  const colors = useMobileColors()
  return <LoadingSpinner size={size ?? 18} color={color ?? colors.textPrimary} />
}

/** The tab's 24 pt title at the top of its list, or above an empty state; the computer it shows under it. */
export function MobileHomeTabTitle(props: {
  title: string
  tabTitle: MobileHomeTabTitleState
  computer?: HomeTabComputer | null
}) {
  // The native header's large title already names the tab and its computer.
  if (NATIVE_SCREEN_HEADER) {
    return null
  }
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
