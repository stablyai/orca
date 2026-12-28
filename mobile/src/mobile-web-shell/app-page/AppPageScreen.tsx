import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Linking, View } from 'react-native'
import { useQueryClient } from '@tanstack/react-query'
import { useIsFocused, useNavigation, useRouter, type Href } from 'expo-router'
import {
  OrcaMobileWebShellView,
  type OrcaMobileWebShellViewHandle
} from '../../../modules/orca-mobile-web-shell/src/index'
import { parseMobileWebShellLoadState } from '../../../modules/orca-mobile-web-shell/src/load-state'
import { loadHostCatalog } from '../../host-catalog/host-store'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { useNativeDeviceVerbs } from '../../platform/use-native-device-verbs'
import { useNativeImageActions } from '../../platform/image-actions/native-image-actions'
import { useOpenHostStackRoute } from '../../navigation/use-open-host-stack-route'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../transport/connection/client-context'
import { BRIDGE_APP_VERB } from '../bridge/app-page/bridge-app-page'
import type { BridgeNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import { readComputerFrame, tagComputerFrame } from '../bridge/app-page/computer-frames'
import { createBridgeHost } from '../host-bridge/bridge-host'
import type { BridgeHost } from '../host-bridge/bridge-host-contract'
import { playPageHaptic } from '../native-capabilities/page-haptics'
import { usePageAppPresence } from '../page-document/use-page-app-presence'
import { claimHomeSparePage, takeAppPage } from '../page-document/home-spare-page'
import { usePageFoldDivision } from '../page-geometry/page-fold-division'
import { cancelledShellNavigationTarget } from '../routing/cancelled-navigation-target'
import { useShellPageBack } from '../routing/use-shell-page-back'
import { useShellPageStorageRefresh } from '../page-storage/use-shell-page-storage-refresh'
import { mintShellSessionId } from '../session/shell-session-id'
import type { AppPageGeneration } from './app-page-generation'
import { createComputerBridges, type ComputerBridges } from './computer-bridges'
import { offlineRpcClient } from './offline-rpc-client'
import { serveAppAct } from './serve-app-act'
import { serveComputerVerb } from './serve-computer-verb'
import { useAppPageFacts } from './use-app-page-facts'
import { usePageRecovery } from './use-page-recovery'
import { useLaunchInit } from './use-launch-init'
import { useAppPageStorage } from './use-app-page-storage'

// How far from the edge a swipe back may start while something on the page is dragged sideways.
const EDGE_SWIPE = 32

// Answered per computer (serve-computer-verb.ts), or only on a computer's own page.
const COMPUTER_VERBS = [
  'native.storage.read',
  'native.pdf.view',
  'native.document.view',
  'native.file.share',
  'native.store.rows',
  'native.video.save'
] as const

const isComputerVerb = (verb: BridgeNativeVerb): verb is (typeof COMPUTER_VERBS)[number] =>
  COMPUTER_VERBS.some((known) => known === verb)

const noParams = (): Record<string, string> => ({})

export type AppPageScreenProps = {
  pathname: string
  params?: Record<string, string>
  generation: AppPageGeneration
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
  const queryClient = useQueryClient()
  const connections = useRpcClientContext()
  const openHostStackRoute = useOpenHostStackRoute()
  const openInHostDocument = useOpenHostStackRoute(true)
  const colorScheme = useMobileColorScheme()
  const uiLocale = useMobileUiLocale()
  const keyboardInset = Math.max(0, useKeyboardOcclusion())
  const fold = usePageFoldDivision(generation.routeGrants)
  // The page stays mounted under a pushed screen, and only the app knows when it is back in view.
  // A launch that reopens a chat mounts Home already covered.
  const focused = useIsFocused()
  const { facts, rereadComputers } = useAppPageFacts(focused, launchTap)
  const storage = useAppPageStorage(pathname)
  // Null for the instant it takes to learn whether this page is already loading.
  const [sessionId, setSessionId] = useState<string | null>(null)
  useEffect(() => {
    let stale = false
    void takeAppPage(generation.directory, pathname)
      .then((loading) => loading ?? claimHomeSparePage(generation.directory))
      .then((loading) => {
        if (!stale) {
          setSessionId((held) => held ?? loading ?? mintShellSessionId())
        }
      })
    return () => {
      stale = true
    }
  }, [generation.directory, pathname])
  const [backClaimed, setBackClaimed] = useState(false)
  const viewRef = useRef<OrcaMobileWebShellViewHandle | null>(null)
  const hostRef = useRef<BridgeHost | null>(null)
  const computersRef = useRef<ComputerBridges | null>(null)
  // What the page said before the stored values were in: its ready, and more from one already drawing.
  const earlyFramesRef = useRef<string[]>([])
  const receiveRef = useRef((json: string): void => {
    const tagged = readComputerFrame(json)
    if (hostRef.current === null) {
      earlyFramesRef.current.push(json)
    } else if (tagged === null) {
      hostRef.current.receive(json)
    } else if (tagged !== 'malformed') {
      computersRef.current?.receive(tagged)
    }
  })
  const serveDeviceVerb = useNativeDeviceVerbs(sessionId, '', false)
  const serveImageAction = useNativeImageActions(sessionId)

  const openUrl = (url: string): void => {
    void Linking.openURL(url).catch((error: unknown) =>
      console.warn('[app-page] could not open a URL for the page', { url, error })
    )
  }
  const serveNativeVerb = (verb: BridgeNativeVerb, verbParams: unknown): Promise<unknown> => {
    if (verb === BRIDGE_APP_VERB) {
      return serveAppAct(verbParams, {
        connections,
        queryClient,
        rereadComputers,
        openPairing: (code) => router.push({ pathname: '/pair-confirm', params: { code } }),
        isPaired: (hostId) =>
          latestRef.current.facts.computers?.some(({ id }) => id === hostId) === true,
        isRemovable: (hostId) =>
          latestRef.current.facts.computers?.find(({ id }) => id === hostId)?.removable === true,
        renewComputer: async (hostId) => {
          const host = (await loadHostCatalog()).find(({ id }) => id === hostId)
          if (host?.openedBy === undefined) {
            return false
          }
          router.push({
            pathname: '/open-computer',
            params: { key: host.publicKeyB64, renew: '1' }
          })
          return true
        },
        keepLaunchPicture: () => saveLaunchInit(true),
        backFromEdgeOnly: (on) =>
          navigation.setOptions({
            gestureResponseDistance: on ? { end: EDGE_SWIPE } : undefined
          }),
        filled: () => latestRef.current.onFilled?.(),
        openComputerScreen: (hostId, target, inHostDocument) =>
          (inHostDocument ? openInHostDocument : openHostStackRoute)(hostId, target)
      })
    }
    if (verb === 'native.image.act') {
      return serveImageAction(verbParams)
    }
    return isComputerVerb(verb)
      ? Promise.reject(new Error(`${verb} belongs to a computer`))
      : serveDeviceVerb(verb, verbParams)
  }
  const latest = {
    facts,
    storage,
    keyboardInset,
    fold,
    colorScheme,
    uiLocale,
    serveNativeVerb,
    onPainted,
    onFailed,
    onSwapSafe,
    onFilled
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
      setSessionId(mintShellSessionId())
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

  const routeKey = JSON.stringify(params ?? {})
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
      route: { pathname, params: JSON.parse(routeKey) },
      // Every other screen is pushed by the app, with the phone's own transition and swipe.
      pageRoutes: [pathname],
      routeGrants: generation.routeGrants,
      safeAreaInsets: now.fold.safeAreaInsets,
      keyboardInset: now.keyboardInset,
      pageGeometry: now.fold.geometry,
      foldDivision: now.fold.division,
      colorScheme: now.colorScheme,
      uiLocale: now.uiLocale,
      readAppFacts: () => latestRef.current.facts,
      readClientIdentity: () => null,
      readStorage: () => latestRef.current.storage.read(),
      onStorageWrite: (key, value) => latestRef.current.storage.write(key, value),
      serveNativeVerb: (verb, verbParams) => latestRef.current.serveNativeVerb(verb, verbParams),
      onNavigate: (href, replace) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge has parsed it as a rooted path.
        const target = href as Href
        void (replace ? router.replace(target) : router.push(target))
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
      onPageFault: (error) => recovery.onFault(error.message),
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
  }, [
    connections,
    generation,
    pathname,
    recovery,
    routeKey,
    router,
    saveLaunchInit,
    sessionId,
    storageReady
  ])

  useEffect(() => hostRef.current?.publishAppFacts(), [facts])
  useShellPageStorageRefresh(
    storage.refresh,
    useCallback(() => hostRef.current?.publishStorage(), [])
  )
  useEffect(() => hostRef.current?.publishColorScheme(colorScheme), [colorScheme])
  useEffect(() => hostRef.current?.publishUiLocale(uiLocale), [uiLocale])
  useEffect(() => hostRef.current?.publishKeyboardInset(keyboardInset), [keyboardInset])
  useEffect(
    () => hostRef.current?.publishSafeAreaInsets(fold.safeAreaInsets),
    [fold.safeAreaInsets]
  )
  useEffect(() => hostRef.current?.publishPageGeometry(fold.geometry), [fold.geometry])
  useEffect(() => hostRef.current?.publishFoldDivision(fold.division), [fold.division])
  usePageAppPresence('', (frame) => hostRef.current?.sendAppFrame(frame))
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
          onExternalNavigation={(event) => {
            const target = cancelledShellNavigationTarget(event.nativeEvent.url)
            if (target !== null) {
              openUrl(target)
            }
          }}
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
