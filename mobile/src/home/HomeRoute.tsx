import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router'
import { View } from 'react-native'
import { AppPageScreen } from '../mobile-web-shell/app-page/AppPageScreen'
import { buildIsAtFault } from '../mobile-web-shell/app-page/use-page-recovery'
import { useAppNotifications } from '../mobile-web-shell/app-page/use-app-notifications'
import { HOME_TAB_ROUTE_PARAM } from '../mobile-web-shell/bridge/app-page/page-home-tab'
import { currentHomeTab, takeLaunchHomeTab } from '../navigation/restore/launch-place-session'
import { launchPlaceReopened } from '../navigation/restore/launch-reopened'
import {
  HOME_PAGE_ENABLED,
  askHomePageToDraw,
  homeLaunchPage,
  homePageDrawn,
  homePageRefused,
  homePageStalled,
  keepHomeLaunchInit
} from './home-launch'
import type * as BuiltInHomeModule from './MobileHomeScreen'
import { homeFilled, onLaunchTap, readLaunchTap } from './launch-cover'
import { useAppInForeground } from './use-app-in-foreground'
import { useHomePageSwap, type HomePage } from './use-home-page-swap'
import { useHomeSparePage } from './use-home-spare-page'
import { useNextHomePage } from './use-next-home-page'
import { useSentTrayInView } from '../new-workspace/sent/sent-workspaces'
import { usePageHomeOnboarding } from './use-page-home-onboarding'

// A launch onto another screen draws Home once that one is up, or as soon as it is asked for.
const HOME_BEHIND_MS = 4_000

// A quarter of the code a launch runs, for a screen the page usually draws instead.
function BuiltInHome({ searchOnOpen = false }: { searchOnOpen?: boolean }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the type is of the module it requires.
  const { MobileHomeScreen } = require('./MobileHomeScreen') as typeof BuiltInHomeModule
  return <MobileHomeScreen searchOnOpen={searchOnOpen} />
}

type Shown = { by: 'deciding' } | { by: 'app' } | ({ by: 'page' } & HomePage)

function createHomeWanted(): [Promise<void>, () => void] {
  let want: () => void = () => {}
  const wanted = new Promise<void>((resolve) => {
    want = resolve
    setTimeout(resolve, HOME_BEHIND_MS)
  })
  return [wanted, want]
}

/** Home, drawn by the newest page on the phone, or by the app's own copy when there is none or it fails. */
export function HomeRoute() {
  const { search } = useLocalSearchParams<{ search?: string }>()
  // A workspace page only has access to one host. The app owns cross-computer search.
  return search === '1' ? <BuiltInHome searchOnOpen /> : <HomeContent />
}

function HomeContent() {
  const [home, setHome] = useState<Shown>(HOME_PAGE_ENABLED ? { by: 'deciding' } : { by: 'app' })
  const hostIds = useNextHomePage()
  const [homeWanted, wantHome] = useState(createHomeWanted)[0]
  const focused = useIsFocused()
  // A link's screen opens over Home at once; the last place reopens only after Home has mounted.
  const [startsCovered] = useState(!focused)
  useFocusEffect(
    useCallback(() => {
      if (startsCovered || launchPlaceReopened()) {
        wantHome()
      }
    }, [startsCovered, wantHome])
  )
  useEffect(() => {
    if (!HOME_PAGE_ENABLED) {
      return
    }
    let stale = false
    void homeLaunchPage().then(async (page) => {
      const tab = page === null ? null : await takeLaunchHomeTab()
      if (page !== null && (startsCovered || launchPlaceReopened())) {
        await homeWanted
      }
      if (!stale) {
        setHome(page === null ? { by: 'app' } : { by: 'page', page, tab })
      }
    })
    return () => {
      stale = true
    }
  }, [homeWanted, startsCovered])

  // Only the app's own Home knows how to start with no computer: signing in, scanning a code.
  const unpaired = home.by === 'page' && hostIds?.length === 0
  // iOS also starts the app in the background for a push, where nothing draws.
  const inView = useAppInForeground(focused)
  // Before the first layout is reported, which is when the splash asks whether to wait for Home.
  useLayoutEffect(() => {
    if (HOME_PAGE_ENABLED) {
      askHomePageToDraw(inView && !unpaired)
    }
  }, [inView, unpaired])
  if (home.by === 'app' || unpaired) {
    return <BuiltInHome />
  }
  if (home.by === 'deciding') {
    return <View />
  }
  return (
    <PageHome
      shown={home}
      hostIds={hostIds ?? []}
      onSwapped={(next) => setHome({ by: 'page', ...next })}
      onFailed={(reason) => {
        console.warn('[home] the page could not draw Home; showing the built-in one', { reason })
        if (buildIsAtFault(reason)) {
          homePageRefused(home.page.buildId)
        } else {
          homePageStalled()
        }
        setHome({ by: 'app' })
      }}
    />
  )
}

function PageHome(props: {
  shown: HomePage
  hostIds: readonly string[]
  onSwapped: (next: HomePage) => void
  onFailed: (reason: string) => void
}) {
  usePageHomeOnboarding()
  useAppNotifications()
  // Its page draws the tray, which the app can't see.
  useSentTrayInView(useIsFocused())
  useHomeSparePage(props.hostIds)
  const { shown } = props
  const swap = useHomePageSwap(props.onSwapped)
  const launchTap = useSyncExternalStore(onLaunchTap, readLaunchTap)
  // Keyed by build, so the page that takes over is the one already drawn, not a new one.
  const pages = [
    ...(swap.incoming === null ? [] : [{ ...swap.incoming, waiting: true }]),
    { ...shown, waiting: false }
  ]
  return (
    <View style={{ flex: 1 }}>
      {pages.map(({ page, tab, waiting }) => (
        <View
          key={page.buildId}
          style={{ position: 'absolute', inset: 0, zIndex: waiting ? 0 : 1 }}
          pointerEvents={waiting ? 'none' : 'auto'}
          accessibilityElementsHidden={waiting}
          importantForAccessibility={waiting ? 'no-hide-descendants' : 'auto'}
        >
          <AppPageScreen
            pathname="/"
            {...(tab === null ? {} : { params: { [HOME_TAB_ROUTE_PARAM]: tab } })}
            generation={page}
            waiting={waiting}
            onPainted={waiting ? swap.onIncomingPainted : () => homePageDrawn(page.buildId)}
            onFailed={waiting ? swap.onIncomingFailed : props.onFailed}
            onSwapSafe={waiting ? undefined : swap.onSwapSafe}
            onLaunchInit={
              waiting
                ? undefined
                : (init, picture) => keepHomeLaunchInit(page.buildId, init, picture)
            }
            onFilled={waiting ? undefined : homeFilled}
            launchTap={waiting ? null : launchTap}
            launchParams={() => ({ [HOME_TAB_ROUTE_PARAM]: currentHomeTab() })}
          />
        </View>
      ))}
    </View>
  )
}
