import { useCallback, useEffect, useRef, useState } from 'react'
import { View, type LayoutChangeEvent } from 'react-native'
import { isBlankBrowserUrl } from '../browser/pane-view/browser-url'
import { MobileLocalBrowser } from '../browser/MobileLocalBrowser'
import { MobileLocalBrowserFullScreen } from '../browser/MobileLocalBrowserFullScreen'
import { MobileLocalBrowserToast } from '../browser/MobileLocalBrowserToast'
import type { MobileBrowserViewMode } from '../browser/screencast/browser-screencast-request-parameters'
import {
  canRenderBrowserLocally,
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

type Tab = {
  worktreeId: string
  url: string
  viewMode: MobileBrowserViewMode
  network: MobileLocalBrowserNetwork
}

type Placed = Tab & {
  id: string
  // Each accepted show, so a replacement in the same worktree never keeps the last one's page.
  instance: number
  frame: BridgeBrowserViewFrame
  // Bumped when full screen hands a page back, so the placed view reopens it.
  generation: number
  end: (ending: BridgeBrowserViewEnding, left?: Pick<Tab, 'viewMode' | 'url'>) => void
}

// Each open is its own request, so a new one never shows the last one's failure.
type FullScreen = Tab & { fromPlaced: boolean; request: number }

let lastFullScreenRequest = 0
let lastPlacement = 0

function openedFullScreen(tab: Tab, fromPlaced: boolean): FullScreen {
  return { ...tab, fromPlaced, request: ++lastFullScreenRequest }
}

const NO_TUNNEL = { status: 'unavailable' } as const
const STREAM_HANDOFFS: ReadonlySet<BridgeBrowserViewEnding> = new Set([
  'streamed',
  'streamedFullScreen',
  'failed'
])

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
  // Bumped when the page document changes, so a request it started does not land on the next one.
  const session = useRef(0)
  const [pageOrigin, setPageOrigin] = useState({ x: 0, y: 0 })
  const [toast, setToast] = useState<string | null>(null)
  const dismissToast = useCallback(() => setToast(null), [])

  const place = useCallback((next: Placed | null) => {
    placedRef.current = next
    setPlaced(next)
  }, [])
  const endPlaced = useCallback(
    (ending: BridgeBrowserViewEnding) => {
      placedRef.current?.end(ending, live.current ?? undefined)
      live.current = null
      place(null)
      // Full screen opened from the placed view belongs to it, so it goes with it.
      setFullScreen((open) => (open?.fromPlaced ? null : open))
    },
    [place]
  )

  // A new page document starts with nothing drawn over it.
  useEffect(() => {
    return () => {
      session.current += 1
      wanted.current = null
      endPlaced('hidden')
      setFullScreen(null)
    }
  }, [endPlaced, sessionId])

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
      const started = session.current
      const network = settingNetwork(await loadBrowserDrawing())
      if (session.current !== started) {
        return {}
      }
      setFullScreen(
        openedFullScreen(
          {
            worktreeId: parsed.worktreeId,
            url: parsed.url,
            viewMode: parsed.viewMode ?? 'mobile',
            network
          },
          false
        )
      )
      return {}
    },
    [requireLocal]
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
          place({ ...current, ...next, generation: current.generation + 1 })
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
      const started = session.current
      const drawing = await loadBrowserDrawing()
      if (wanted.current !== parsed.id || session.current !== started) {
        return { ended: 'hidden' }
      }
      if (!parsed.network && drawing === 'stream') {
        return { ended: 'setting' }
      }
      endPlaced('replaced')
      return new Promise<BridgeBrowserViewResult>((resolve) => {
        const tab = {
          worktreeId: parsed.worktreeId,
          url: startingUrl.current ?? parsed.url,
          viewMode: parsed.viewMode,
          network: parsed.network ?? settingNetwork(drawing)
        }
        live.current = tab
        place({
          ...tab,
          id: parsed.id,
          instance: ++lastPlacement,
          frame: startingFrame.current ?? parsed.frame,
          generation: 0,
          end: (ended, left) =>
            resolve({
              ended,
              ...(left ? { viewMode: left.viewMode } : {}),
              // The address the user browsed to goes back only to the stream that carries it on.
              ...(left && STREAM_HANDOFFS.has(ended) ? { url: left.url } : {})
            })
        })
        if (parsed.fullScreen) {
          setFullScreen(openedFullScreen(tab, true))
        }
      })
    },
    [endPlaced, place, requireLocal]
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

  // One tunnel serves the placed view and full screen: the host holds one per connection, and a web view's proxy
  // applies to every view on its host's store. Only the view on screen holds it.
  const tunnelWorktreeId = fullScreen?.worktreeId ?? placed?.worktreeId ?? ''
  const sharesTunnel = placed !== null && placed.worktreeId === tunnelWorktreeId
  const tunnel = useMobileBrowserLocalTunnel(
    client,
    hostId,
    tunnelWorktreeId,
    fullScreen
      ? fullScreen.network === 'host' ||
          (sharesTunnel && !fullScreen.fromPlaced && placed.network === 'host')
      : sharesTunnel && placed.network === 'host'
  )

  if (!client) {
    return { serve, serveView, onPageLayout, route, withLayout, overlay: null }
  }
  const visible =
    placed !== null &&
    placed.frame.width > 0 &&
    placed.frame.height > 0 &&
    fullScreen?.fromPlaced !== true
  const updateLive = (change: Partial<Tab>): void => {
    live.current = live.current && { ...live.current, ...change }
  }
  // While its full screen is open, the hidden placed view's own navigation is not what the user sees.
  const updateLiveFromPlaced = (change: Partial<Tab>): void => {
    if (fullScreen?.fromPlaced !== true) {
      updateLive(change)
    }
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
            key={`${placed.instance}:${placed.generation}`}
            client={client}
            hostId={hostId}
            worktreeId={placed.worktreeId}
            initialUrl={placed.url}
            initialNetwork={placed.network}
            initialViewMode={placed.viewMode}
            tunnel={sharesTunnel ? tunnel : fullScreen ? NO_TUNNEL : undefined}
            onViewModeChange={(viewMode) => updateLiveFromPlaced({ viewMode })}
            onNetworkChange={(network) => {
              updateLive({ network })
              const current = placedRef.current
              if (current) {
                place({ ...current, network })
              }
            }}
            onUrlChange={(url) => updateLiveFromPlaced({ url })}
            fullScreen={{
              active: false,
              onToggle: () => setFullScreen(openedFullScreen(live.current ?? placed, true))
            }}
            pending={null}
            onStreamFromHost={() => endPlaced('streamed')}
            onHostTunnelFailed={() => endPlaced('failed')}
            onToast={setToast}
          />
          <MobileLocalBrowserToast message={toast} onDismiss={dismissToast} />
        </View>
      )}
      {fullScreen && (
        <MobileLocalBrowserFullScreen
          key={fullScreen.request}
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
            }
            setFullScreen(null)
          }}
          onStreamFromHost={() => {
            if (fullScreen.fromPlaced) {
              endPlaced('streamedFullScreen')
            }
            setFullScreen(null)
          }}
        />
      )}
    </>
  )
  return { serve, serveView, onPageLayout, route, withLayout, overlay }
}

const stylesSheet = themedStyleSheet((colors) => ({
  placed: {
    position: 'absolute',
    backgroundColor: colors.bgBase
  },
  hidden: {
    display: 'none'
  }
}))
