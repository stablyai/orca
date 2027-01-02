import { startAndroidForegroundPushPresentation } from '../src/notifications/foreground-delivery/android-foreground-push'
import { registerPushDismissalTask } from '../src/notifications/dismissal/push-background-dismissal'
import { readNativeNotificationData } from '../src/notifications/payload-identity/native-notification-data'
import {
  notificationViewingOfRoute,
  setNotificationViewingWorkspace
} from '../src/notifications/delivery-policy/notification-viewing-policy'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform, View } from 'react-native'
import {
  Stack,
  ThemeProvider,
  useGlobalSearchParams,
  usePathname,
  type ErrorBoundaryProps
} from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'
import * as Notifications from 'expo-notifications'
import { liftLaunchCover } from '../modules/orca-mobile-web-shell/src/spare-document'
import { APPEARANCE_STORAGE_KEY, startMobileAppearance } from '../src/theme/mobile-appearance'
import { themedStyleSheet, useThemedStyles } from '../src/theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../src/theme/use-mobile-color-scheme'
import { navigationThemeForScheme } from '../src/theme/navigation-theme'
import { OrcaLogo } from '../src/components/icons/OrcaLogo'
import { RpcClientProvider } from '../src/transport/connection/client-context'
import { OrcaQueryProvider } from '../src/query/orca-query-provider'
import { getNotificationNavigationTarget } from '../src/notifications/navigation/notification-routing'
import { useOpenNotificationRoute } from '../src/notifications/navigation/use-open-notification-route'
import {
  isRemotePushTrigger,
  pushNotificationRouteData,
  foregroundNotificationBehavior
} from '../src/notifications/foreground-delivery/push-receive'
import { startPushTokenSync } from '../src/notifications/push-registration'
import { ensureDesktopNotificationChannel } from '../src/notifications/foreground-delivery/desktop-notification-channel'
import { loadHostCatalog } from '../src/host-catalog/host-store'
import { LaunchPlaceRestore } from '../src/navigation/restore/LaunchPlaceRestore'
import { LAUNCH_PLACE_KEY, launchPlaceReady } from '../src/navigation/restore/launch-place-session'
import { launchPlaceReopened } from '../src/navigation/restore/launch-reopened'
import { revealHome } from '../src/home/launch-cover'
import { homeInView, homeReady, startHomeLaunch } from '../src/home/home-launch'
import { APP_PAGE_RECORD_KEY } from '../src/mobile-web-shell/app-page/app-page-record'
import { usePairingLinks } from '../src/navigation/use-pairing-links'
import { readWorkspaceRouteExecutionHost } from '../src/navigation/route-param-reader'
import { takeLaunchNotification } from '../src/navigation/initial-launch-intent'
import { recoverMobileRelayPairing } from '../src/pairing/mobile-relay-pairing-recovery'
import { appUpdateChecker, isRetiredGithubAndroidApp } from '../src/app-update/app-update-runtime'
import { phoneAccount } from '../src/account/phone-account'
import { PhoneComputersUpkeep } from '../src/account/computers/PhoneComputersUpkeep'
import { AppMoveScreen } from '../src/app-move/AppMoveScreen'
import { NavigatorSideArea, screenSideAreaLayout } from '../src/layout/screen-side-area'
import { BotLinkRouter } from '../src/bots/links/BotLinkRouter'
import { SideRailProvider } from '../src/layout/side-rail'
import { SentWorkspaceVisit } from '../src/new-workspace/sent/SentWorkspaceVisit'
import { useFollowDeviceUiLocale } from '../src/i18n/use-follow-device-ui-locale'
import { useReduceMotion } from '../src/platform/accessibility/use-reduced-motion'
import { appWindowInfo, isSecondaryAppWindow } from '../src/platform/multi-window'
import { startMobileUiLanguage, UI_LANGUAGE_STORAGE_KEY } from '../src/i18n/ui-language-preference'
import { multiGetAsyncStorage } from '../src/storage/async-storage-batch'
import { FEED_PREVIEW_LAYOUT_KEY, seedFeedPreviewLayout } from '../src/home/feed-preview-layout'
import { HOME_BOT_PINS_KEY, seedHomeBotPins } from '../src/home/bots/home-bot-pins'
import { HOME_TAB_ORDER_KEY, seedHomeTabOrder } from '../src/home/tabs/home-tab-order'
import { subscribeMobileUiLanguage } from '../src/i18n/mobile-i18n'
import { startDeviceStore } from '../src/device-store/device-store'
import { publishContainedFaultReporter } from '../src/diagnostics/contained-fault'
import { startJsStallWatch } from '../src/diagnostics/js-stall-watch'
import { recordNativeRenderError } from '../src/diagnostics/native-render-log'
import { MobileCrashReportPrompt } from '../src/diagnostics/crash/MobileCrashReportPrompt'
import {
  NativeScreenErrorBoundary,
  NativeScreenRecovery
} from '../src/components/feedback/NativeScreenRecovery'

export function ErrorBoundary(props: ErrorBoundaryProps) {
  useEffect(() => {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 35) {
      void liftLaunchCover().catch(() => {})
    }
  }, [])
  // Root layout is unmounted when this fallback renders, so retrying remounts the Stack at Home.
  return <NativeScreenRecovery {...props} onHome={() => void props.retry()} />
}

// A link that starts the app opens over Home, so Back goes there and not out of the app.
export const unstable_settings = { anchor: 'index' }

// A secondary window is another Activity with its own JS runtime; device-wide services stay in the main window.
const auxiliaryWindow = isSecondaryAppWindow()
const secondaryLaunchRoute = auxiliaryWindow ? appWindowInfo().route : null
const secondaryLaunchPath = secondaryLaunchRoute?.split('?')[0] ?? null

// Expo Router may report decoded dynamic segments; accept either spelling of the launch path.
function launchRouteShown(pathname: string, launchPath: string | null): boolean {
  if (launchPath === null || pathname === launchPath) {
    return true
  }
  try {
    return pathname === decodeURIComponent(launchPath)
  } catch {
    return false
  }
}

// Keep splash visible until React content is ready to avoid a blank frame.
if (!auxiliaryWindow) {
  SplashScreen.preventAutoHideAsync()
}
// Batch splash-blocking appearance and UI language reads into one AsyncStorage.multiGet query.
const bootPreferences = multiGetAsyncStorage([
  APPEARANCE_STORAGE_KEY,
  UI_LANGUAGE_STORAGE_KEY,
  FEED_PREVIEW_LAYOUT_KEY,
  HOME_TAB_ORDER_KEY,
  LAUNCH_PLACE_KEY,
  HOME_BOT_PINS_KEY,
  APP_PAGE_RECORD_KEY
]).catch((): readonly (string | null)[] => [])
// Apply the phone's scheme before the first render; the saved choice lands under the splash.
const appearanceReady = startMobileAppearance(
  bootPreferences.then(([appearance = null]) => appearance)
)
// Likewise the UI language: the saved choice and its catalog load under the splash.
const languageReady = startMobileUiLanguage(bootPreferences.then(([, language = null]) => language))
// Feed's last shape rides the same read, so its first frame keeps each section's room.
seedFeedPreviewLayout(bootPreferences.then(([, , layout = null]) => layout))
seedHomeTabOrder(bootPreferences.then(([, , , tabOrder = null]) => tabOrder))
// No default: a failed read isn't an empty list of pins.
seedHomeBotPins(bootPreferences.then((values): string | null | undefined => values[5]))
const storedLaunchPlace = bootPreferences.then(([, , , , place = null]) => place)
// Home's page starts loading here, ahead of every screen, so it is close to drawn when Home mounts.
if (!auxiliaryWindow) {
  startHomeLaunch(bootPreferences.then(([, , , , , , page = null]) => page))
}

if (!auxiliaryWindow) {
  // Create orca-desktop channel at boot: background FCM can arrive before socket subscription, and Android drops unknown-channel pushes.
  void ensureDesktopNotificationChannel().catch(() => {})
  // Channel names show in Android settings; rename them in the active language.
  subscribeMobileUiLanguage(() => {
    void ensureDesktopNotificationChannel().catch(() => {})
  })
  void registerPushDismissalTask().catch(() => {})

  // Register before scheduling so foreground delivery uses the same suppression policy.
  Notifications.setNotificationHandler({
    handleNotification: foregroundNotificationBehavior
  })
}

publishContainedFaultReporter((error) => recordNativeRenderError(error, 'row'))

// Survive root recovery, including shells without clearLastNotificationResponse.
const handledNotificationIds = new Set<string>()

// Keep route-param tracking in a leaf so every navigation doesn't re-render RootLayout and the entire provider tree.
function NotificationViewingTracker() {
  const pathname = usePathname()
  const {
    hostId,
    worktreeId,
    executionHost: routeExecutionHost,
    expectedPeerFingerprint,
    environmentId,
    sessionId
  } = useGlobalSearchParams<{
    hostId?: string
    worktreeId?: string
    executionHost?: string
    expectedPeerFingerprint?: string | string[]
    environmentId?: string
    sessionId?: string
  }>()
  const executionHost = readWorkspaceRouteExecutionHost(routeExecutionHost)
  useEffect(() => {
    setNotificationViewingWorkspace(
      notificationViewingOfRoute(pathname, {
        hostId,
        worktreeId,
        executionHost,
        expectedPeerFingerprint,
        environmentId,
        sessionId
      })
    )
    return () => setNotificationViewingWorkspace(null)
  }, [
    pathname,
    hostId,
    worktreeId,
    executionHost,
    expectedPeerFingerprint,
    environmentId,
    sessionId
  ])
  return null
}

export default function RootLayout() {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const colorScheme = useMobileColorScheme()
  const statusBarStyle = colorScheme === 'dark' ? 'light' : 'dark'
  const reduceMotion = useReduceMotion()
  useFollowDeviceUiLocale()
  const openNotificationRoute = useOpenNotificationRoute()
  usePairingLinks()
  const splashHiddenRef = useRef(false)
  const routePathname = usePathname()
  const [secondaryCovered, setSecondaryCovered] = useState(secondaryLaunchRoute !== null)

  useEffect(() => {
    if (!secondaryCovered) {
      return
    }
    if (launchRouteShown(routePathname, secondaryLaunchPath)) {
      setSecondaryCovered(false)
      return
    }
    // Only an escape hatch: a route that never renders must not leave the window covered forever.
    const timer = setTimeout(() => setSecondaryCovered(false), 10_000)
    return () => clearTimeout(timer)
  }, [routePathname, secondaryCovered])

  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    // Reconcile the crash-persistent pairing journal before another scan can replace it.
    void recoverMobileRelayPairing()
  }, [])

  // Re-register rolled APNs/FCM tokens with every paired host or delivery silently stops.
  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    return startPushTokenSync()
  }, [])
  // Cold start, then foreground and timer checks on the desktop updater's cadence.
  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    return appUpdateChecker.start()
  }, [])
  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    return startAndroidForegroundPushPresentation()
  }, [])
  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    return startJsStallWatch()
  }, [])
  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    return phoneAccount.start()
  }, [])

  // Notification taps arrive through expo-notifications, not Linking; route both cold and warm responses to their host/worktree.
  useEffect(() => {
    if (auxiliaryWindow) {
      return
    }
    let disposed = false

    function clearLastNotificationResponse() {
      try {
        Notifications.clearLastNotificationResponse()
      } catch {
        // Older native shells may lack clear API; duplicate guards still protect this JS runtime.
      }
    }

    function getInitialNotificationResponse(): Notifications.NotificationResponse | null {
      try {
        return Notifications.getLastNotificationResponse()
      } catch {
        return null
      }
    }

    async function getNavigationTarget(notification: Notifications.Notification) {
      const hosts = await loadHostCatalog().catch(() => null)
      const data = readNativeNotificationData(notification.request)
      // Gateway pushes identify hosts by key fingerprint; without catalog resolution, never fall back to their raw hostId.
      const routeData = pushNotificationRouteData(
        data,
        hosts ?? [],
        isRemotePushTrigger(notification.request.trigger)
      )
      return getNotificationNavigationTarget(routeData, {
        knownHostIds: hosts ? new Set(hosts.map((host) => host.id)) : undefined,
        credentialStatusByHostId: hosts
          ? new Map(hosts.map((host) => [host.id, host.credentialStatus]))
          : undefined
      })
    }

    async function handleNotificationResponse(response: Notifications.NotificationResponse) {
      if (response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) {
        clearLastNotificationResponse()
        return
      }

      const notificationId = response.notification.request.identifier
      if (handledNotificationIds.has(notificationId)) {
        return
      }
      handledNotificationIds.add(notificationId)
      // Bound process-lifetime tap dedup with FIFO eviction.
      if (handledNotificationIds.size > 256) {
        const oldest = handledNotificationIds.values().next().value
        if (oldest !== undefined) {
          handledNotificationIds.delete(oldest)
        }
      }

      const target = await getNavigationTarget(response.notification)
      clearLastNotificationResponse()
      if (disposed) {
        return
      }
      if (target) {
        openNotificationRoute(target)
      }
    }

    const initialResponse = takeLaunchNotification() ? getInitialNotificationResponse() : null
    if (initialResponse) {
      void handleNotificationResponse(initialResponse)
    }

    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      void handleNotificationResponse(response)
    })
    return () => {
      disposed = true
      sub.remove()
    }
  }, [openNotificationRoute])

  // Hide splash only after Stack layout; a placeholder render can precede real screen content and expose a grey gap.
  const onNavigatorLayout = useCallback(async () => {
    if (splashHiddenRef.current) {
      return
    }
    splashHiddenRef.current = true
    await Promise.all([
      appearanceReady,
      languageReady,
      launchPlaceReady().then(() => (launchPlaceReopened() ? undefined : homeReady()))
    ])
    // Let the language switch and the reopened screen commit before revealing the first frame.
    await new Promise((resolve) => requestAnimationFrame(resolve))
    // Kick off native splash-hide immediately so a startDeviceStore() error can never leave the splash stuck.
    void revealHome(homeInView).catch(() => {})
    const splashHide = SplashScreen.hideAsync().catch(() => {})
    if (!auxiliaryWindow) {
      try {
        startDeviceStore()
      } catch (error) {
        console.warn('[mobile] device store start failed', error)
      }
    }
    await splashHide
  }, [])

  return (
    <RpcClientProvider>
      <OrcaQueryProvider>
        <NotificationViewingTracker />
        <LaunchPlaceRestore stored={storedLaunchPlace} />
        {auxiliaryWindow ? null : <PhoneComputersUpkeep />}
        <View style={styles.root} onLayout={onNavigatorLayout}>
          <StatusBar style={statusBarStyle} />
          <NativeScreenErrorBoundary>
            <ThemeProvider value={navigationThemeForScheme(colorScheme)}>
              <SideRailProvider>
                <NavigatorSideArea>
                  <Stack
                    screenLayout={screenSideAreaLayout}
                    screenOptions={{
                      headerStyle: { backgroundColor: colors.bgPanel },
                      headerTintColor: colors.textPrimary,
                      headerTitleStyle: { fontSize: 16, fontWeight: '600' },
                      contentStyle: { backgroundColor: colors.bgBase },
                      headerShadowVisible: false,
                      // iOS 26 also goes back from a swipe mid-screen, which fights whatever is dragged sideways there.
                      fullScreenGestureEnabled: false,
                      // iOS takes the style from the top native screen, not from <StatusBar>.
                      statusBarStyle: Platform.OS === 'ios' ? statusBarStyle : undefined
                      // Leave orientation unset: react-native-screens overrides rotation lock even for default; Android manifest fullUser honors the user’s setting.
                    }}
                  >
                    <Stack.Screen
                      name="index"
                      options={{
                        headerShown: false,
                        headerTitle: () => <OrcaLogo size={22} />
                      }}
                    />
                    <Stack.Screen name="pair-scan" options={{ headerShown: false }} />
                    <Stack.Screen name="pair" options={{ headerShown: false }} />
                    <Stack.Screen name="pair-confirm" options={{ headerShown: false }} />
                    <Stack.Screen
                      name="mobile-onboarding"
                      options={{ headerShown: false, presentation: 'modal', gestureEnabled: false }}
                    />
                    <Stack.Screen name="settings" options={{ headerShown: false }} />
                    <Stack.Screen name="host-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="appearance-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="terminal-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="terminal-font-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="terminal-keys" options={{ headerShown: false }} />
                    <Stack.Screen name="native-chat-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="browser-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="voice-settings" options={{ headerShown: false }} />
                    <Stack.Screen name="notifications" options={{ headerShown: false }} />
                    <Stack.Screen name="troubleshoot" options={{ headerShown: false }} />
                    <Stack.Screen name="troubleshoot-issue" options={{ headerShown: false }} />
                    <Stack.Screen name="connection-log" options={{ headerShown: false }} />
                    <Stack.Screen name="about" options={{ headerShown: false }} />
                    <Stack.Screen name="sign-in" options={{ headerShown: false }} />
                    <Stack.Screen name="sign-in-company" options={{ headerShown: false }} />
                    <Stack.Screen name="account" options={{ headerShown: false }} />
                    <Stack.Screen name="open-computer" options={{ headerShown: false }} />
                    <Stack.Screen
                      name="artifacts"
                      options={{
                        headerShown: false,
                        animation: reduceMotion ? 'fade' : 'slide_from_bottom'
                      }}
                    />
                    <Stack.Screen name="artifact" options={{ headerShown: false }} />
                    <Stack.Screen name="h" options={{ headerShown: false }} />
                    <Stack.Screen
                      name="new-workspace"
                      options={{
                        headerShown: false,
                        // Draws nothing of its own: the launcher draws its own backdrop over Home.
                        presentation: 'transparentModal',
                        animation: 'none',
                        contentStyle: { backgroundColor: 'transparent' }
                      }}
                    />
                  </Stack>
                </NavigatorSideArea>
                {/* Last, so its waiting drawer sits above whatever screen the link landed on. */}
                <BotLinkRouter />
                <SentWorkspaceVisit />
              </SideRailProvider>
            </ThemeProvider>
            {isRetiredGithubAndroidApp ? <AppMoveScreen /> : null}
          </NativeScreenErrorBoundary>
          {/* Outside the boundary: it asks over the recovery screen a failed render leaves. */}
          <MobileCrashReportPrompt />
          {secondaryCovered ? <View style={styles.windowCover} /> : null}
        </View>
      </OrcaQueryProvider>
    </RpcClientProvider>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  windowCover: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.bgBase
  }
}))
