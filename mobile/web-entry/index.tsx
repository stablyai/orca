// Web shell entry for the phone’s h/[hostId] route tree, packaged by build:mobile-web.
// Must stay the first import: later modules use built-ins older WebViews lack.
import './install-older-webview-polyfills'
import { useEffect, type PropsWithChildren } from 'react'
import { createRoot } from 'react-dom/client'
import type { QueryClient } from '@tanstack/react-query'
import { ExpoRoot } from 'expo-router'
import {
  applyOneGround,
  applyMobileColorScheme,
  getMobileColorScheme,
  getMobilePalette,
  subscribeMobileColorScheme
} from '../src/theme/mobile-theme'
import type { BridgeRpcClient } from '../src/mobile-web-shell/bridge/client-state/bridge-rpc-client-contract'
import {
  bootstrapShellPage,
  createShellPageClient,
  stampPageMountState,
  type PageMountTarget
} from '../src/mobile-web-shell/bridge/page-lifecycle/page-bootstrap'
import {
  linkOpenResultSchema,
  storageReadResultSchema
} from '../src/mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import {
  BRIDGE_CHAT_DISMISS_ZONE_GRANT,
  BRIDGE_CONNECTOR_RETURN_GRANT,
  BRIDGE_HOST_CATALOGS_GRANT,
  bridgeExternalLinkMaxChars
} from '../src/mobile-web-shell/bridge/protocol/bridge-frame-fields'
import {
  publishChatDismissZonePublisher,
  syncSettledKeyboardInset
} from '../src/mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import {
  emitPageConnectorReturnWaitStart,
  onPageConnectorReturn,
  publishPageConnectorReturnWaiting
} from '../src/mobile-web-shell/bridge/page-lifecycle/bridge-connector-return'
import {
  deliverConnectorReturn,
  hasWaitingConnectorReturn,
  publishConnectorReturnClaimPublisher,
  publishConnectorReturnReach,
  publishConnectorReturnWaitStart
} from '../src/bots/connectors/connector-return-link'
import {
  publishPageStorage,
  refreshPageTerminalSettings
} from '../src/mobile-web-shell/bridge/page-storage/page-async-storage'
import {
  createPageDeviceStore,
  publishPageDeviceStore
} from '../src/mobile-web-shell/bridge/page-storage/page-device-store'
import {
  RouteScreenPaintProvider,
  createRouteScreenPaintReporter,
  reportAfterFirstPaint
} from '../src/mobile-web-shell/bridge/page-lifecycle/page-first-paint'
import { PageFaultBoundary } from '../src/mobile-web-shell/bridge/page-lifecycle/page-fault-boundary'
import type { BridgeUiLocale } from '../src/mobile-web-shell/bridge/protocol/bridge-envelope'
import { BRIDGE_OPEN_ROUTE_PARAM } from '../src/mobile-web-shell/bridge/page-lifecycle/bridge-route-update'
import {
  activateMobileUiLocale,
  subscribeMobileUiLanguage,
  translate
} from '../src/i18n/mobile-i18n'
import { startPageLocaleCatalogs } from '../src/i18n/page-locale-catalog-source'
import { getUiIntlLocale } from '../src/i18n/ui-intl-locale'
import { readDeviceUiLocaleTags, resolveUiLocaleFromTags } from '../src/i18n/system-ui-locale'
import { savedMentionLists } from '../src/bots/hosts/kept-bots-fence'
import { publishPageHostProfile } from '../src/mobile-web-shell/bridge/page-lifecycle/page-host-profile'
import {
  iosTooOldCopy,
  renderIosTooOldPanel,
  webKitRunsThePage
} from '../src/mobile-web-shell/bridge/page-lifecycle/page-ios-too-old'
import { preloadBootRoutes } from '../src/navigation/boot-route-preload'
import { publishExternalLinkOpener } from '../src/platform/external-links/external-link.web'
import { publishContainedFaultReporter } from '../src/diagnostics/contained-fault'
import { publishHapticsNotifier } from '../src/platform/haptics/haptics.web'
import { hostOs } from '../src/platform/host-os.web'
import { startBlurringOnKeyboardClose } from '../src/platform/keyboard/keyboard-close-blur.web'
import { publishShellKeyboardSource } from '../src/platform/keyboard/keyboard-occlusion.web'
import { startKeepingArrowKeysInTextFields } from '../src/platform/keyboard/text-field-arrow-keys.web'
import { startOpeningWhatWasPressed } from '../src/platform/pressed-target.web'
import { startIgnoringRepeatTaps } from '../src/platform/repeat-tap.web'
import { startTappingBesideGlides } from '../src/platform/tap-beside-glide.web'
import { applyPageTextScale } from '../src/platform/web-document/page-text-scale'
import { startAnsweringStatusBarTaps } from '../src/platform/status-bar/status-bar-tap.web'
// Select the page-client provider explicitly; the builder aliases extensionless screen imports to this same web module.
import { AppPageRpcClientProvider } from '../src/transport/connection/app-page-client-context.web'
import { askApp } from '../src/mobile-web-shell/bridge/app-page/page-app-settings'
import {
  publishPageComputers,
  type PageComputers
} from '../src/mobile-web-shell/bridge/app-page/page-computers'
import {
  HOME_TAB_ROUTE_PARAM,
  publishPageHomeTab
} from '../src/mobile-web-shell/bridge/app-page/page-home-tab'
import {
  BRIDGE_ALERT_VERB,
  alertResultSchema
} from '../src/mobile-web-shell/bridge/native-capabilities/bridge-alert-verb'
import { RpcClientProvider } from '../src/transport/connection/client-context.web'
import { OrcaQueryProvider } from '../src/query/orca-query-provider.web'
import { createOrcaQueryClient } from '../src/query/orca-query-client'
import {
  awaitFirstPaintRestore,
  startPageQueryPersistence
} from '../src/query/page-query-persistence'
import { publishAlertPresenter } from './alert-page'
// Body replaced at build time: esbuild has no require.context, so the builder synthesizes one.
import routeContext from './route-manifest'

const PAGE_FRAMES = {
  requestFrame: (callback: () => void) => requestAnimationFrame(callback),
  cancelFrame: (handle: number) => {
    cancelAnimationFrame(handle)
  }
}

// The h/ tree omits the native root provider, so supply ExpoRoot’s wrapper after init gives us a client.
// Router suspense handles pending chunks; rejected chunks belong to the outer fault boundary.
function createRootProviders(
  client: BridgeRpcClient,
  computers: PageComputers | null,
  target: PageMountTarget,
  queryClient: QueryClient
) {
  // Wait for the second frame before dropping the shell’s cover; a React commit alone proves no paint.
  const reportRouteScreenPaint = createRouteScreenPaintReporter(PAGE_FRAMES, () => {
    client.notifyPagePainted()
  })
  return function RootProviders({ children }: PropsWithChildren) {
    // Child-first effects prove router commit, possibly its suspense fallback; screen paint is reported separately.
    useEffect(() => {
      stampPageMountState(target, 'mounted')
    }, [])
    const screens = (
      <OrcaQueryProvider client={queryClient}>
        <RouteScreenPaintProvider report={reportRouteScreenPaint}>
          {children}
        </RouteScreenPaintProvider>
      </OrcaQueryProvider>
    )
    return computers === null ? (
      <RpcClientProvider client={client}>{screens}</RpcClientProvider>
    ) : (
      <AppPageRpcClientProvider client={client} computers={computers}>
        {screens}
      </AppPageRpcClientProvider>
    )
  }
}

// The shell's `open` target paints first; a target that can't be parsed boots the document's own route.
function bootRoute(openTarget: string | undefined): URL {
  try {
    return new URL(openTarget ?? window.location.href, window.location.href)
  } catch {
    return new URL(window.location.href)
  }
}

// Older shells send no language; follow the WebView's, which tracks the phone's.
function activatePageUiLocale(locale: BridgeUiLocale | null): Promise<void> {
  return activateMobileUiLocale(locale ?? resolveUiLocaleFromTags(readDeviceUiLocaleTags()))
}

// Mount after the newest activation, not a superseded one that settled first.
async function settleLatest(latest: () => Promise<void>): Promise<void> {
  let current: Promise<void>
  do {
    current = latest()
    await current
  } while (current !== latest())
}

// Build outside React because an unresolved route tree cannot mount its own recovery panel.
function renderShellTooOldPanel(container: HTMLElement): void {
  const panel = document.createElement('div')
  panel.setAttribute('role', 'alert')
  panel.style.cssText =
    'font:16px/1.5 system-ui,-apple-system,sans-serif;color:#e6e6e6;background:#141414;' +
    'min-height:100vh;display:flex;flex-direction:column;align-items:center;' +
    'justify-content:center;gap:8px;padding:24px;text-align:center'
  const title = document.createElement('div')
  title.style.cssText = 'font-weight:600'
  title.textContent = translate('webShell.shellTooOld.title', 'Update Orca to open this workspace')
  const body = document.createElement('div')
  body.style.cssText = 'color:#9a9a9a;font-size:14px'
  body.textContent = translate(
    'webShell.shellTooOld.body',
    'This version of the app cannot open the workspace it downloaded.'
  )
  panel.append(title, body)
  container.replaceChildren(panel)
}

const container = document.getElementById('root')
if (!container) {
  throw new Error('[orca-mobile-web-app] #root missing')
}
const target = document.documentElement
// Keep <html> transparent: overlay routes show the native screen through it, and the shell paints bgBase behind the rest.
function paintDocumentScheme(): void {
  const colors = getMobilePalette()
  target.style.setProperty('--muted-foreground', colors.textMuted)
  target.style.setProperty('--foreground', colors.textPrimary)
  target.style.colorScheme = getMobileColorScheme()
}
paintDocumentScheme()
subscribeMobileColorScheme(paintDocumentScheme)
// The WebView picks CJK glyph variants and hyphenation from <html lang>.
subscribeMobileUiLanguage(() => {
  target.lang = getUiIntlLocale()
})
stampPageMountState(target, 'started')

const shell = createShellPageClient((pathname) => void preloadBootRoutes(pathname))
const shellClient = shell?.client ?? null
bootstrapShellPage({
  target,
  client: shellClient,
  replaceUrl: (href) => {
    history.replaceState(null, '', href)
  },
  mount: (client, session) => {
    // Apply before the first render so no component paints the default dark palette first.
    applyMobileColorScheme(session.colorScheme)
    client.onColorSchemeUpdate(applyMobileColorScheme)
    applyPageTextScale(session.fontScale)
    client.onFontScaleUpdate(applyPageTextScale)
    // Before any screen reads the paired list, which on an app page is the app's.
    const computers = shell === null ? null : publishPageComputers(client, shell.channels)
    // Apps up to 0.0.89 go back from a swipe anywhere on their pages until one asks for this.
    if (hostOs() === 'ios') {
      void askApp({ action: 'back-from-edge-only', on: true }).catch(() => {})
    }
    publishPageHomeTab(session.route?.params?.[HOME_TAB_ROUTE_PARAM] ?? null)
    publishAlertPresenter(
      session.grants.native.includes(BRIDGE_ALERT_VERB)
        ? async (params) =>
            alertResultSchema.parse((await client.callNativeVerb(BRIDGE_ALERT_VERB, params)).result)
              .pressed
        : null
    )
    // The app sends its settings again each time this page comes back to view; another page may have saved meanwhile.
    client.onStorageUpdate(() => savedMentionLists.clear())
    const deviceStore = createPageDeviceStore(client)
    if (computers === null) {
      publishPageDeviceStore(deviceStore)
    }
    // A shell that skipped the catalog chunks has the page read its catalog from the desktop; before the first load.
    if (session.grants.native.includes(BRIDGE_HOST_CATALOGS_GRANT)) {
      startPageLocaleCatalogs({ client, store: deviceStore })
    }
    // Subscribe before the first catalog load so a switch during startup is not lost; the latest request wins.
    let uiLocaleActivation = activatePageUiLocale(session.uiLocale)
    client.onUiLocaleUpdate((locale) => {
      uiLocaleActivation = activatePageUiLocale(locale)
    })
    // Before any route loads: on an older iOS their chunks fail to parse, and the shell would show
    // only that the app could not be opened.
    if (!webKitRunsThePage()) {
      void settleLatest(() => uiLocaleActivation).then(() => {
        const paint = () => {
          renderIosTooOldPanel(container, iosTooOldCopy(navigator.userAgent))
        }
        paint()
        subscribeMobileUiLanguage(paint)
        subscribeMobileColorScheme(paint)
        // The shell's cover stays up until the page reports painted.
        reportAfterFirstPaint(PAGE_FRAMES, () => {
          client.notifyPagePainted()
        })
      })
      return
    }
    // Publish plain-function seams before first render because effects and initial list paint already read them.
    publishPageHostProfile(session.host)
    publishExternalLinkOpener(
      // Older shells only take the link; this one says whether an app opened it.
      session.grants.native.includes('native.link.open')
        ? async (url) => {
            try {
              return linkOpenResultSchema.parse(
                (await client.callNativeVerb('native.link.open', { url })).result
              ).opened
            } catch {
              // A reply lost while the phone was in the other app doesn't mean nothing opened.
              return true
            }
          }
        : (url) => client.notifyExternalLink(url),
      bridgeExternalLinkMaxChars((grant) => session.grants.native.includes(grant))
    )
    publishHapticsNotifier((kind) => client.notifyHaptics(kind))
    publishContainedFaultReporter((error, componentStack) => {
      client.notifyPageFault(error, componentStack, true)
    })
    const canReturnConnectorLinks = session.grants.native.includes(BRIDGE_CONNECTOR_RETURN_GRANT)
    publishConnectorReturnReach(canReturnConnectorLinks)
    if (canReturnConnectorLinks) {
      publishConnectorReturnClaimPublisher(client.claimConnectorReturns)
      publishConnectorReturnWaitStart(emitPageConnectorReturnWaitStart)
      onPageConnectorReturn(deliverConnectorReturn)
      publishPageConnectorReturnWaiting(hasWaitingConnectorReturn)
    }
    if (session.grants.native.includes(BRIDGE_CHAT_DISMISS_ZONE_GRANT)) {
      publishChatDismissZonePublisher(client.publishChatDismissZone)
      syncSettledKeyboardInset(session.keyboardInset)
      client.onKeyboardInsetUpdate((height) => syncSettledKeyboardInset(height, true))
    }
    // Expose shell keyboard height to hooks and plain functions.
    publishShellKeyboardSource({
      read: () => client.getShellSession()?.keyboardInset ?? 0,
      motionMs: () => client.getShellSession()?.keyboardMotionMs,
      move: () => client.getShellSession()?.keyboardMove,
      subscribe: client.onKeyboardInsetUpdate
    })
    startBlurringOnKeyboardClose()
    startKeepingArrowKeysInTextFields()
    startAnsweringStatusBarTaps()
    startTappingBesideGlides()
    // First, so a tap it ignores is not handed to what was pressed.
    startIgnoringRepeatTaps()
    startOpeningWhatWasPressed()
    // Without a host in init, leave every storage key unwritable for older shells.
    publishPageStorage(
      session.storage,
      (key, value) => client.notifyStorageWrite(key, value),
      session.host?.id ?? '',
      session.route?.pathname ?? '',
      session.storageOversize,
      session.ownsHostArea
        ? async (key) =>
            storageReadResultSchema.parse(
              (await client.callNativeVerb('native.storage.read', { key })).result
            ).value
        : null
    )
    // The shell's target or the top of a rebuilt stack paints first, so that is the screen to preload and restore.
    const route = bootRoute(
      session.route?.params?.[BRIDGE_OPEN_ROUTE_PARAM] ?? session.route?.trail?.at(-1)
    )
    const queryClient = createOrcaQueryClient()
    // One store read for the first screen's stored data, alongside the catalog and route loads.
    const firstPaintRestore = startPageQueryPersistence(
      queryClient,
      deviceStore,
      session.host?.id ?? '',
      route
    )
    client.onStorageUpdate(() => {
      const current = client.getShellSession()
      if (current !== null) {
        refreshPageTerminalSettings(current.storage, current.storageOversize)
      }
    })
    const bootRoutes = preloadBootRoutes(route.pathname)
    // Activation settles to English on failure and preloads settle either way, so the page always mounts.
    void Promise.all([settleLatest(() => uiLocaleActivation), bootRoutes])
      .then(() => awaitFirstPaintRestore(firstPaintRestore))
      .then(() => {
        // Only an iPhone Duo has a direction pad's room beside its page.
        if (client.getShellSession()?.pageGeometry.directionPadAvailable) {
          applyOneGround()
        }
        createRoot(container).render(
          // Catch outside ExpoRoot so route-resolution/import failures cannot bypass the page boundary.
          <PageFaultBoundary
            onFault={(error, componentStack) => {
              client.notifyPageFault(error, componentStack)
            }}
          >
            <ExpoRoot
              context={routeContext}
              // Pass the post-init URL explicitly; ExpoRoot’s import-time location predates bridge frames and still names /.
              location={new URL(window.location.href)}
              wrapper={createRootProviders(client, computers, target, queryClient)}
            />
          </PageFaultBoundary>
        )
      })
  },
  refuseUnroutedShell: () => {
    void activatePageUiLocale(shellClient?.getShellSession()?.uiLocale ?? null).then(() => {
      renderShellTooOldPanel(container)
    })
  }
})
