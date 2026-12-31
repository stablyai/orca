import { useLayoutEffect, useRef, useState } from 'react'
import { Linking, View } from 'react-native'
import { useIsFocused, useNavigation, useRouter, type Href } from 'expo-router'
import {
  OrcaMobileWebShellView,
  type OrcaMobileWebShellViewHandle
} from '../../../modules/orca-mobile-web-shell/src/index'
import { parseMobileWebShellLoadState } from '../../../modules/orca-mobile-web-shell/src/load-state'
import { NATIVE_APP_LOG_ID } from '../../diagnostics/native-render-log'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { tagComputerFrame } from '../bridge/app-page/computer-frames'
import { recordShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import { pageFaultLine } from '../diagnostics/shell-lifecycle-log'
import { createBridgeHost } from '../host-bridge/bridge-host'
import { playPageHaptic } from '../native-capabilities/page-haptics'
import { usePageFoldDivision } from '../page-geometry/page-fold-division'
import { usePageFontScale } from '../page-geometry/page-font-scale'
import { repeatsLastPush } from '../../navigation/repeated-push'
import { cancelledShellNavigationTarget } from '../routing/cancelled-navigation-target'
import { notePageTap } from '../routing/note-page-tap'
import { useShellPageBack } from '../routing/use-shell-page-back'
import type { AppPageGeneration } from './app-page-generation'
import { createComputerBridges } from './computer-bridges'
import { offlineRpcClient } from './offline-rpc-client'
import { useAppPageFrames } from './use-app-page-frames'
import { useAppPageSession } from './use-app-page-session'
import { useAppPageVerbs } from './use-app-page-verbs'
import { usePublishAppPageState } from './use-publish-app-page-state'
import { serveComputerVerb } from './serve-computer-verb'
import { BRIDGE_TAILSCALE_SETTINGS_GRANT } from '../bridge/app-page/bridge-app-page-names'
import { useAppPageFacts } from './use-app-page-facts'
import { usePageRecovery } from './use-page-recovery'
import { useLaunchInit } from './use-launch-init'
import { useAppPageStorage } from './use-app-page-storage'

function openUrl(url: string): void {
  void Linking.openURL(url).catch((error: unknown) =>
    console.warn('[app-page] could not open a URL for the page', { url, error })
  )
}

function followOutside(url: string): void {
  const target = cancelledShellNavigationTarget(url)
  if (target !== null) {
    openUrl(target)
  }
}

const noParams = (): Record<string, string> => ({})

type AppPageScreenProps = {
  pathname: string
  params?: Record<string, string>
  generation: AppPageGeneration
  /** Drawn behind the page in view, to take its place. */
  waiting?: boolean
  /** The page drew its first frame. */
  onPainted: () => void
  /** The page cannot run; the caller shows the app's own screen instead. */
  onFailed: (reason: string) => void
  /** Answers a return from the background, and `askPagesAgain`: whether replacing the page now loses nothing. */
  onSwapSafe?: (safe: boolean) => void
  /** The answer that lets this page draw before the app runs, for the next launch; null when it may not be shown. */
  onLaunchInit?: (init: unknown, picture: boolean) => void
  /** The page's real rows are on the screen. */
  onFilled?: () => void
  /** Where the user tapped a picture of this page before it was up. */
  launchTap?: { readonly x: number; readonly y: number } | null
  /** The route params a launch would open it with. */
  launchParams?: () => Record<string, string>
}

/**
 * Draws one of the app's own screens with a page a computer put on this phone. The page belongs to no
 * computer: it reaches each paired one through that computer's own bridge.
 */
export function AppPageScreen({
  pathname,
  params,
  generation,
  waiting = false,
  onPainted,
  onFailed,
  onSwapSafe,
  onLaunchInit,
  onFilled,
  launchTap = null,
  launchParams
}: AppPageScreenProps) {
  const styles = useThemedStyles(stylesSheet)
  const router = useRouter()
  const navigation = useNavigation()
  const connections = useRpcClientContext()
  const colorScheme = useMobileColorScheme()
  const fontScale = usePageFontScale()
  const uiLocale = useMobileUiLocale()
  const keyboardInset = Math.max(0, useKeyboardOcclusion())
  const fold = usePageFoldDivision(generation.routeGrants)
  // The page stays mounted under a pushed screen, and only the app knows when it is back in view.
  // A launch that reopens a chat mounts Home already covered.
  const focused = useIsFocused()
  const { facts, rereadComputers } = useAppPageFacts(
    focused,
    launchTap,
    pathname === '/settings' && generation.routeGrants.includes(BRIDGE_TAILSCALE_SETTINGS_GRANT)
  )
  const storage = useAppPageStorage(pathname)
  const { sessionId, renew } = useAppPageSession(generation.directory, pathname)
  const [backClaimed, setBackClaimed] = useState(false)
  const viewRef = useRef<OrcaMobileWebShellViewHandle | null>(null)
  const { hostRef, computersRef, earlyFramesRef, receiveRef } = useAppPageFrames()
  const serveNativeVerb = useAppPageVerbs({
    sessionId,
    readFacts: () => latestRef.current.facts,
    rereadComputers,
    isWaiting: () => latestRef.current.waiting,
    keepLaunchPicture: () => saveLaunchInit(true),
    filled: () => latestRef.current.onFilled?.()
  })
  const latest = {
    facts,
    storage,
    keyboardInset,
    fold,
    colorScheme,
    fontScale,
    uiLocale,
    serveNativeVerb,
    waiting,
    onPainted,
    onFailed,
    onSwapSafe,
    onFilled,
    params: params ?? {}
  }
  const latestRef = useRef(latest)
  useLayoutEffect(() => {
    latestRef.current = latest
  })

  const recovery = usePageRecovery({
    inView: focused,
    restart: () => {
      earlyFramesRef.current = []
      setBackClaimed(false)
      renew()
    },
    giveUp: onFailed
  })

  const saveLaunchInit = useLaunchInit({
    host: hostRef,
    pathname,
    params: launchParams ?? noParams,
    inView: focused,
    facts,
    save: onLaunchInit
  })

  const storageReady = storage.ready
  useLayoutEffect(() => {
    if (!storageReady || sessionId === null) {
      return
    }
    const now = latestRef.current
    const post = (json: string): Promise<void> =>
      viewRef.current?.postBridgeMessage(json) ??
      Promise.reject(new Error('the app page is not mounted'))
    const host = createBridgeHost({
      client: offlineRpcClient,
      post,
      buildId: generation.buildId,
      sessionId,
      sessionEstablished: false,
      route: { pathname, params: now.params },
      // Every other screen is pushed by the app, with the phone's own transition and swipe.
      pageRoutes: [pathname],
      routeGrants: generation.routeGrants,
      safeAreaInsets: now.fold.safeAreaInsets,
      keyboardInset: now.keyboardInset,
      pageGeometry: now.fold.geometry,
      foldDivision: now.fold.division,
      colorScheme: now.colorScheme,
      fontScale: now.fontScale,
      uiLocale: now.uiLocale,
      readAppFacts: () => latestRef.current.facts,
      readClientIdentity: () => null,
      readStorage: () => latestRef.current.storage.read(),
      onStorageWrite: (key, value) => latestRef.current.storage.write(key, value),
      serveNativeVerb: (verb, verbParams) => latestRef.current.serveNativeVerb(verb, verbParams),
      onNavigate: (href, replace) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge has parsed it as a rooted path.
        const target = href as Href
        notePageTap()
        if (replace) {
          router.replace(target)
        } else if (!repeatsLastPush(href)) {
          router.push(target)
        }
      },
      onNavigateBack: () => {
        if (!router.canGoBack()) {
          return 'nothing-to-pop'
        }
        router.back()
        return 'popped'
      },
      onExternalLink: openUrl,
      onHaptic: playPageHaptic,
      onPageFault: (error, { contained }) =>
        contained
          ? recordShellLifecycleLine(NATIVE_APP_LOG_ID, pageFaultLine(error, contained))
          : recovery.onFault(error.message),
      onPageReady: () => {},
      onPagePainted: () => {
        recovery.onPainted()
        latestRef.current.onPainted()
        saveLaunchInit()
      },
      onPageBackClaim: setBackClaimed,
      onPageSwapSafe: (safe) => latestRef.current.onSwapSafe?.(safe),
      onPageLocation: () => {},
      onRouteParamClear: () => {},
      onRouteRefused: (issue) => latestRef.current.onFailed(`route-refused: ${issue}`)
    })
    const computers = createComputerBridges({
      connections,
      sessionId,
      buildId: generation.buildId,
      isPaired: (hostId) =>
        latestRef.current.facts.computers?.some(({ id }) => id === hostId) === true,
      post: ({ hostId, frame }) => post(tagComputerFrame(hostId, frame)),
      serveNativeVerb: (hostId, verb, verbParams) =>
        serveComputerVerb(hostId, connections.getExistingClient(hostId), verb, verbParams)
    })
    hostRef.current = host
    computersRef.current = computers
    earlyFramesRef.current.splice(0).forEach(receiveRef.current)
    return () => {
      hostRef.current = null
      computersRef.current = null
      computers.dispose()
      host.dispose()
    }
  }, [connections, generation, pathname, recovery, router, saveLaunchInit, sessionId, storageReady])

  usePublishAppPageState(hostRef, {
    facts,
    refreshStorage: storage.refresh,
    colorScheme,
    fontScale,
    uiLocale,
    fold,
    route: { pathname, params: params ?? {} }
  })
  useShellPageBack({
    claimed: backClaimed,
    isFocused: () => navigation.isFocused(),
    sendBack: () => hostRef.current?.sendBack() ?? false,
    setOptions: navigation.setOptions,
    parent: navigation.getParent()
  })
  return (
    <View ref={fold.rootRef} onLayout={fold.onRootLayout} style={styles.root} testID="app-page">
      {sessionId === null ? null : (
        <OrcaMobileWebShellView
          key={sessionId}
          ref={viewRef}
          style={styles.view}
          onLayout={fold.onShellLayout}
          generationDirectory={generation.directory}
          sessionId={sessionId}
          bridgeEnabled
          appPage
          backEdgeSwipe={backClaimed}
          onBackEdgeSwipe={() => hostRef.current?.sendBack()}
          onBridgeMessage={({ nativeEvent: { json } }) => receiveRef.current(json)}
          onExternalNavigation={({ nativeEvent: { url } }) => followOutside(url)}
          onLoadState={(event) => {
            const load = parseMobileWebShellLoadState(event.nativeEvent)
            if (load?.state === 'failed') {
              recovery.onLoadFailed(load.reason, load.reclaimed === true)
            }
          }}
        />
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1, backgroundColor: colors.groupedPage },
  view: { flex: 1 }
}))
