import { useFocusEffect } from 'expo-router'
import { useCallback, useState, type ReactNode } from 'react'
import { BackHandler, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSoftKeyboard } from '../platform/keyboard/keyboard-occlusion'
import { useMobileDictationClearance } from '../dictation/mobile-dictation-host-context'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileHomeController } from './use-mobile-home-controller'
import { HOME_TABS, type HomeTabId } from './tabs/home-tabs'
import { MobileHomeFab } from './tabs/MobileHomeFab'
import { MobileHomeTabBar } from './tabs/MobileHomeTabBar'
import { MobileHomeTabContent } from './tabs/MobileHomeTabContent'

// The floating button's height plus its gap above the tab bar.
const FAB_CLEARANCE = 56 + spacing.lg

/** Home with its drawn tab bar; phones use the native tab bar in app/(home) instead. */
export function MobileHomeScreen() {
  const styles = useThemedStyles(stylesSheet)
  const insets = useSafeAreaInsets()
  const [tab, setTab] = useState<HomeTabId>('feed')
  // A tab mounts on first visit and then stays mounted, keeping its scroll and data.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<HomeTabId>>(() => new Set(['feed']))
  const [automationsHostId, setAutomationsHostId] = useState<string | null>(null)
  const [tabBarHeight, setTabBarHeight] = useState(0)
  const [agentsBarHeight, setAgentsBarHeight] = useState(0)
  const [botsBarHeight, setBotsBarHeight] = useState(0)
  const [focused, setFocused] = useState(true)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )
  // What Home's bottom chrome covers: the tab bar, plus the Agents or Bots bar above it.
  const bottomCovered =
    tabBarHeight + (tab === 'agents' ? agentsBarHeight : tab === 'bots' ? botsBarHeight : 0)
  // The pill floats over whatever screen is on top, so only a focused Home asks it to clear Home's bars.
  useMobileDictationClearance(focused ? bottomCovered : 0)
  const onBarHeightChange = useCallback((barTab: HomeTabId, height: number) => {
    if (barTab === 'agents') {
      setAgentsBarHeight(height)
    } else if (barTab === 'bots') {
      setBotsBarHeight(height)
    }
  }, [])

  const selectTab = useCallback((next: HomeTabId) => {
    setTab(next)
    setVisitedTabs((visited) => (visited.has(next) ? visited : new Set([...visited, next])))
  }, [])
  const seeAllAgents = useCallback(() => selectTab('agents'), [selectTab])
  const seeAllBots = useCallback(() => selectTab('bots'), [selectTab])
  const home = useMobileHomeController({
    toastBottomInset: bottomCovered,
    onSeeAllAgents: seeAllAgents,
    onSeeAllBots: seeAllBots
  })

  // Android Back from another tab returns to Feed before it leaves the app.
  useFocusEffect(
    useCallback(() => {
      if (tab === 'feed') {
        return undefined
      }
      const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
        selectTab('feed')
        return true
      })
      return () => subscription.remove()
    }, [selectTab, tab])
  )

  const fab = home.createAction(tab, automationsHostId)
  // The floating button covers the last row unless the list can scroll past it.
  const contentBottom = spacing.xl + (fab ? FAB_CLEARANCE : 0)

  return (
    // Agent rows swipe; no gesture root sits above Home.
    <GestureHandlerRootView style={styles.fill}>
      <SafeAreaView style={styles.container} edges={['top']}>
        <View style={styles.fill}>
          {HOME_TABS.map((id) =>
            visitedTabs.has(id) ? (
              <View key={id} style={id === tab ? styles.fill : styles.hidden}>
                <MobileHomeTabContent
                  id={id}
                  home={home}
                  bottomInset={contentBottom}
                  active={id === tab}
                  onBarHeightChange={onBarHeightChange}
                  onAutomationsHostChange={setAutomationsHostId}
                />
              </View>
            ) : null
          )}
        </View>
        <MobileHomeFab
          visible={fab != null}
          accessibilityLabel={fab?.label ?? ''}
          bottom={tabBarHeight + spacing.lg}
          onPress={() => fab?.onPress()}
        />
        <View onLayout={(event) => setTabBarHeight(event.nativeEvent.layout.height)}>
          <HomeTabBarUnderKeyboard focused={focused}>
            <MobileHomeTabBar
              tabs={HOME_TABS}
              active={tab}
              bottomInset={insets.bottom}
              agentsBadge={home.data.agentsNeedingYou.length}
              botsBadge={home.data.bots.needsYou}
              onSelect={selectTab}
            />
          </HomeTabBarUnderKeyboard>
        </View>
        {home.overlays}
      </SafeAreaView>
    </GestureHandlerRootView>
  )
}

// The keyboard covers the tab bar, so it steps out and a tab's bottom search bar sits right on the keyboard.
function HomeTabBarUnderKeyboard(props: { focused: boolean; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const keyboardUp = useSoftKeyboard().visible
  // Hidden, not unmounted, so its badges don't replay their entrance; a keyboard above Home leaves it be.
  return <View style={props.focused && keyboardUp && styles.hidden}>{props.children}</View>
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Settings' grouped grey, so Home's white groups read in light.
  container: { flex: 1, backgroundColor: colors.groupedPage },
  fill: { flex: 1 },
  hidden: { display: 'none' }
}))
