import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { View, type LayoutChangeEvent } from 'react-native'
import { isBlankBrowserUrl } from '../browser/pane-view/browser-url'
import { MobileLocalBrowser } from '../browser/MobileLocalBrowser'
import { MobileLocalBrowserFullScreen } from '../browser/MobileLocalBrowserFullScreen'
import { MobileLocalBrowserToast } from '../browser/MobileLocalBrowserToast'
import type { MobileBrowserViewMode } from '../browser/screencast/browser-screencast-request-parameters'
import {
  canRenderBrowserLocally,
  useCanRenderBrowserLocally,
  type MobileBrowserLocalTunnel,
  useMobileBrowserLocalTunnel
} from '../browser/use-mobile-browser-local-tunnel'
import {
  browserLocalParamsSchema,
  browserViewParamsSchema,
  type BridgeBrowserViewEnding,
  type BridgeBrowserViewFrame,
  type BridgeBrowserViewResult,
  type ShellChainVerb
} from '../mobile-web-shell/bridge/native-capabilities/bridge-browser-verbs'
import type { BridgeNativeVerb } from '../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { BridgeNativeVerbRefusedError } from '../mobile-web-shell/host-bridge/bridge-host-errors'
import {
  loadBrowserDrawing,
  type MobileBrowserDrawing,
  type MobileLocalBrowserNetwork
} from '../storage/preferences'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useHostClient } from '../transport/connection/host-client-hooks'
import {
  CONTINUES_ON_HOST,
  keepPlacedTabUrl,
  placedTabUrl,
  type PlacedTab
} from './placed-tab-page'

type Tab = {
  worktreeId: string
  url: string
  viewMode: MobileBrowserViewMode
  network: MobileLocalBrowserNetwork
}

type Placed = Tab &
  PlacedTab & {
    id: string
    frame: BridgeBrowserViewFrame
    // Bumped when full screen hands a page back, so the placed view reopens it.
    generation: number
    end: (ending: BridgeBrowserViewEnding, left?: Pick<Tab, 'viewMode' | 'url'>) => void
  }

// The id is new for each opening, so a request that replaces an open full screen gets a view of its own.
type FullScreen = Tab & { id: number; fromPlaced: boolean }

function settingNetwork(drawing: MobileBrowserDrawing): MobileLocalBrowserNetwork {
  return drawing === 'phone' ? 'phone' : 'host'
}

/**
 * Serves native.browser.local (the tab full screen) and native.browser.view (a native web view placed over the
 * page's pane), both drawn by this app over the served page.
 */
export function useNativeLocalBrowser(
  hostId: string,
  sessionId: string | null
): {
  serve: (params: unknown) => Promise<unknown>
  serveView: (params: unknown) => Promise<unknown>
  onPageLayout: (event: LayoutChangeEvent) => void
  /** The page began loading a document, which replaces the one that asked for what is drawn now. */
  onDocumentStarted: () => void
  /** The shell's verbs, with this browser serving its own two first. */
  route: (
    serveShellVerb: (verb: ShellChainVerb, params: unknown) => Promise<unknown>
  ) => (verb: BridgeNativeVerb, params: unknown) => Promise<unknown>
  /** The page's layout, also told to this browser, which places itself over the page. */
  withLayout: (
    onShellLayout: (event: LayoutChangeEvent) => void
  ) => (event: LayoutChangeEvent) => void
  overlay: React.JSX.Element | null
} {
  const styles = useThemedStyles(stylesSheet)
  const { client } = useHostClient(hostId)
  const [fullScreen, setFullScreen] = useState<FullScreen | null>(null)
  // Bumped by every request, so one still reading the setting gives way to a newer one.
  const lastFullScreenId = useRef(0)
  const openFullScreen = useCallback((tab: Omit<FullScreen, 'id'>) => {
    lastFullScreenId.current += 1
    setFullScreen({ ...tab, id: lastFullScreenId.current })
  }, [])
  const [placed, setPlaced] = useState<Placed | null>(null)
  const placedRef = useRef<Placed | null>(null)
  // The show the page wants now; a hide that arrives while its show is starting clears it.
  const wanted = useRef<string | null>(null)
  // Moves the page sends while that show is starting; the view opens at the latest one.
  const startingFrame = useRef<BridgeBrowserViewFrame | null>(null)
  // The same for an address the host reports while that show is starting.
  const startingUrl = useRef<string | null>(null)
  // The placed tab's page, layout and network as the user changes them.
  const live = useRef<Tab | null>(null)
  // Bumped when the page document goes; a show still reading the setting then belongs to a page that is gone.
  const documentGeneration = useRef(0)
  const [pageOrigin, setPageOrigin] = useState({ x: 0, y: 0 })
  const [toast, setToast] = useState<string | null>(null)
  const dismissToast = useCallback(() => setToast(null), [])

  const place = useCallback((next: Placed | null) => {
    placedRef.current = next
    setPlaced(next)
  }, [])
  const endPlaced = useCallback(
    (ending: BridgeBrowserViewEnding) => {
      const current = placedRef.current
      if (current && live.current) {
        keepPlacedTabUrl(hostId, current, ending, live.current.url)
      }
      current?.end(ending, live.current ?? undefined)
      live.current = null
      place(null)
      // Full screen opened from the placed view belongs to it, so it goes with it.
      setFullScreen((open) => (open?.fromPlaced ? null : open))
    },
    [hostId, place]
  )

  // A new page document starts with nothing drawn over it. A reload within one session reports itself; a new session
  // or an unmount runs the cleanup.
  const onDocumentStarted = useCallback(() => {
    documentGeneration.current += 1
    wanted.current = null
    endPlaced('hidden')
    setFullScreen(null)
  }, [endPlaced])
  useEffect(() => onDocumentStarted, [onDocumentStarted, sessionId])

  // Full screen is a modal, so a request still reading the setting when another screen opened must not cover that one.
  const screenFocused = useRef(true)
  useFocusEffect(
    useCallback(() => {
      screenFocused.current = true
      return () => {
        screenFocused.current = false
      }
    }, [])
  )

  const requireLocal = useCallback(() => {
    if (!canRenderBrowserLocally(client)) {
      throw new BridgeNativeVerbRefusedError(
        'native_browser_unsupported',
        'this phone cannot draw pages itself'
      )
    }
  }, [client])

  const serve = useCallback(
    async (params: unknown) => {
      const parsed = browserLocalParamsSchema.parse(params)
      requireLocal()
      const generation = documentGeneration.current
      const request = ++lastFullScreenId.current
      const network = parsed.network ?? settingNetwork(await loadBrowserDrawing())
      if (
        generation !== documentGeneration.current ||
        request !== lastFullScreenId.current ||
        !screenFocused.current
      ) {
        return {}
      }
      openFullScreen({
        worktreeId: parsed.worktreeId,
        url: parsed.url,
        viewMode: parsed.viewMode ?? 'mobile',
        network,
        fromPlaced: false
      })
      return {}
    },
    [openFullScreen, requireLocal]
  )

  const serveView = useCallback(
    async (params: unknown) => {
      const parsed = browserViewParamsSchema.parse(params)
      const current = placedRef.current
      if (parsed.action === 'move') {
        if (current?.id === parsed.id) {
          place({ ...current, frame: parsed.frame })
        } else if (wanted.current === parsed.id) {
          startingFrame.current = parsed.frame
        }
        return {}
      }
      if (parsed.action === 'adopt') {
        const tab = live.current
        if (current?.id === parsed.id && tab && isBlankBrowserUrl(tab.url)) {
          const next = { ...tab, url: parsed.url }
          live.current = next
          place({
            ...current,
            ...next,
            hostUrl: parsed.url,
            generation: current.generation + 1
          })
          setFullScreen((open) => (open?.fromPlaced ? { ...open, url: parsed.url } : open))
        }
        if (current?.id !== parsed.id && wanted.current === parsed.id) {
          startingUrl.current = parsed.url
        }
        return {}
      }
      if (parsed.action === 'hide') {
        if (wanted.current === parsed.id) {
          wanted.current = null
        }
        if (current?.id === parsed.id) {
          endPlaced('hidden')
        }
        return {}
      }
      requireLocal()
      wanted.current = parsed.id
      startingFrame.current = null
      startingUrl.current = null
      const generation = documentGeneration.current
      const request = parsed.fullScreen ? ++lastFullScreenId.current : null
      const drawing = await loadBrowserDrawing()
      if (wanted.current !== parsed.id || generation !== documentGeneration.current) {
        return { ended: 'hidden' }
      }
      if (!parsed.network && drawing === 'stream') {
        return { ended: 'setting' }
      }
      endPlaced('replaced')
      return new Promise<BridgeBrowserViewResult>((resolve) => {
        const hostUrl = startingUrl.current ?? parsed.url
        const { worktreeId, tabId } = parsed
        const tab = {
          worktreeId,
          url: placedTabUrl(hostId, { worktreeId, tabId, hostUrl }),
          viewMode: parsed.viewMode,
          network: parsed.network ?? settingNetwork(drawing)
        }
        live.current = tab
        place({
          ...tab,
          id: parsed.id,
          tabId,
          hostUrl,
          frame: startingFrame.current ?? parsed.frame,
          generation: 0,
          end: (ended, left) =>
            resolve({
              ended,
              ...(left ? { viewMode: left.viewMode } : {}),
              ...(left && CONTINUES_ON_HOST.has(ended) ? { url: left.url } : {})
            })
        })
        if (request === lastFullScreenId.current && screenFocused.current) {
          openFullScreen({ ...tab, fromPlaced: true })
        }
      })
    },
    [endPlaced, hostId, openFullScreen, place, requireLocal]
  )

  const onPageLayout = useCallback((event: LayoutChangeEvent) => {
    const { x, y } = event.nativeEvent.layout
    setPageOrigin((current) => (current.x === x && current.y === y ? current : { x, y }))
  }, [])
  const route =
    (serveShellVerb: (verb: ShellChainVerb, params: unknown) => Promise<unknown>) =>
    (verb: BridgeNativeVerb, params: unknown): Promise<unknown> =>
      verb === 'native.browser.local'
        ? serve(params)
        : verb === 'native.browser.view'
          ? serveView(params)
          : serveShellVerb(verb, params)
  const withLayout =
    (onShellLayout: (event: LayoutChangeEvent) => void) => (event: LayoutChangeEvent) => {
      onShellLayout(event)
      onPageLayout(event)
    }

  // One tunnel serves the placed view and full screen: the host holds one per connection.
  const tunnelWorktreeId = fullScreen?.worktreeId ?? placed?.worktreeId ?? ''
  const sharesTunnel = placed !== null && placed.worktreeId === tunnelWorktreeId
  const tunnel = useMobileBrowserLocalTunnel(
    client,
    hostId,
    tunnelWorktreeId,
    fullScreen?.network === 'host' || (sharesTunnel && placed.network === 'host')
  )
  // The network the placed tab uses now; full screen opened from it can be on another one.
  const tabNetwork = fullScreen?.fromPlaced ? fullScreen.network : placed?.network
  // The relay cannot carry the tunnel and reports no failure, so the tab goes on in the host's browser.
  const localPossible = useCanRenderBrowserLocally(client)
  const relayed = client !== null && !localPossible && tabNetwork === 'host'
  useEffect(() => {
    if (relayed) {
      endPlaced('failed')
    }
  }, [endPlaced, relayed])

  // Full screen on another worktree holds the connection's tunnel; a second one would be refused, so the placed
  // view waits and reopens its page when full screen closes.
  const placedTunnel = sharesTunnel ? tunnel : fullScreen ? TUNNEL_HELD_BY_FULL_SCREEN : undefined

  if (!client) {
    return { serve, serveView, onPageLayout, onDocumentStarted, route, withLayout, overlay: null }
  }
  const visible =
    placed !== null &&
    placed.frame.width > 0 &&
    placed.frame.height > 0 &&
    fullScreen?.fromPlaced !== true
  const updateLive = (change: Partial<Tab>): void => {
    live.current = live.current && { ...live.current, ...change }
  }
  const overlay = (
    <>
      {placed && (
        <View
          // Kept mounted while hidden so the page, its sign-in and scroll position survive.
          style={[
            styles.placed,
            {
              left: pageOrigin.x + placed.frame.x,
              top: pageOrigin.y + placed.frame.y,
              width: placed.frame.width,
              height: placed.frame.height
            },
            !visible && styles.hidden
          ]}
        >
          <MobileLocalBrowser
            key={`${placed.id}:${placed.generation}`}
            client={client}
            hostId={hostId}
            worktreeId={placed.worktreeId}
            initialUrl={placed.url}
            initialNetwork={placed.network}
            initialViewMode={placed.viewMode}
            tunnel={placedTunnel}
            onViewModeChange={(viewMode) => updateLive({ viewMode })}
            onNetworkChange={(network) => {
              updateLive({ network })
              const current = placedRef.current
              if (current) {
                place({ ...current, network })
              }
            }}
            onUrlChange={(url) => updateLive({ url })}
            fullScreen={{
              active: false,
              onToggle: () => {
                const { worktreeId, url, viewMode, network } = live.current ?? placed
                openFullScreen({ worktreeId, url, viewMode, network, fromPlaced: true })
              }
            }}
            pending={null}
            onStreamFromHost={(url) => {
              if (url) {
                updateLive({ url })
              }
              endPlaced('streamed')
            }}
            // Full screen on the phone's network does not need this tunnel, so it stays open.
            onHostTunnelFailed={() => {
              if (tabNetwork === 'host') {
                endPlaced('failed')
              }
            }}
            onToast={setToast}
          />
          <MobileLocalBrowserToast message={toast} onDismiss={dismissToast} />
        </View>
      )}
      {fullScreen && (
        <MobileLocalBrowserFullScreen
          key={fullScreen.id}
          client={client}
          hostId={hostId}
          worktreeId={fullScreen.worktreeId}
          url={fullScreen.url}
          network={fullScreen.network}
          viewMode={fullScreen.viewMode}
          tunnel={tunnel}
          onViewModeChange={(viewMode) => {
            if (fullScreen.fromPlaced) {
              updateLive({ viewMode })
            }
          }}
          onNetworkChange={(network) =>
            setFullScreen((current) => current && { ...current, network })
          }
          onUrlChange={(url) => {
            if (fullScreen.fromPlaced) {
              updateLive({ url })
            }
          }}
          onClose={(url) => {
            const current = placedRef.current
            if (fullScreen.fromPlaced && current) {
              const tab = { ...(live.current ?? current), url, network: fullScreen.network }
              live.current = tab
              place({ ...current, ...tab, generation: current.generation + 1 })
            } else if (current && current.worktreeId !== fullScreen.worktreeId) {
              place({ ...current, ...live.current, generation: current.generation + 1 })
            }
            setFullScreen(null)
          }}
          onStreamFromHost={(url) => {
            if (fullScreen.fromPlaced) {
              if (url) {
                updateLive({ url })
              }
              // A local address cannot be drawn, so its stream has no way back out of full screen.
              endPlaced(url ? 'streamed' : 'streamedFullScreen')
            }
            setFullScreen(null)
          }}
        />
      )}
    </>
  )
  return { serve, serveView, onPageLayout, onDocumentStarted, route, withLayout, overlay }
}

const TUNNEL_HELD_BY_FULL_SCREEN: MobileBrowserLocalTunnel = { status: 'starting' }

const stylesSheet = themedStyleSheet((colors) => ({
  placed: {
    position: 'absolute',
    backgroundColor: colors.bgBase
  },
  hidden: {
    display: 'none'
  }
}))
