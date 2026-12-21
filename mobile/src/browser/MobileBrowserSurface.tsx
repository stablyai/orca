import { useCallback, useEffect, useState, type ComponentProps } from 'react'
import { View } from 'react-native'
import { translate } from '../i18n/mobile-i18n'
import type { BridgeBrowserViewEnding } from '../mobile-web-shell/bridge/native-capabilities/bridge-browser-verbs'
import { useShellLocalBrowser } from '../platform/shell-local-browser'
import { loadBrowserDrawing, type MobileBrowserDrawing } from '../storage/preferences'
import type { MobileBrowserViewMode } from './screencast/browser-screencast-request-parameters'
import { isBlankBrowserUrl, isPhoneDrawableBrowserUrl } from './pane-view/browser-url'
import { isProxyBypassedBrowserUrl } from './pane-view/proxy-bypassed-url'
import { mobileBrowserPaneStylesSheet } from './pane-view/mobile-browser-pane-styles'
import { useThemedStyles } from '../theme/themed-styles'
import {
  getInitialMobileBrowserViewMode,
  saveMobileBrowserViewMode
} from './pane-view/mobile-browser-view-mode-state'
import type { MobileBrowserFullScreenToggle } from './mobile-browser-drawing-menu'
import { MobileBrowserFullScreenFrame } from './MobileBrowserFullScreenFrame'
import { MobileBrowserPane } from './MobileBrowserPane'
import { MobileBrowserPlacedLocal } from './MobileBrowserPlacedLocal'
import { MobileLocalBrowser } from './MobileLocalBrowser'
import {
  forgetDrawnBrowserUrl,
  rememberDrawnBrowserUrl,
  rememberedDrawnBrowserUrl
} from './drawn-browser-url-memory'
import {
  useCanRenderBrowserLocally,
  useMobileBrowserLocalTunnel
} from './use-mobile-browser-local-tunnel'

type Props = ComponentProps<typeof MobileBrowserPane> & { hostId: string }

// How long after the tab opens the host's first address still counts as the page it opened with.
const FIRST_ADDRESS_WAIT_MS = 10_000

function failureMessage(error: unknown): string {
  return translate('browser.surface.localFailed', 'Streaming from the host: {{reason}}', {
    reason: error instanceof Error ? error.message : String(error)
  })
}

/** Draws pages on the phone when the browser settings say so and it can, and streams the host's browser otherwise. */
export function MobileBrowserSurface({ hostId, ...paneProps }: Props): React.JSX.Element {
  const { client, worktreeId, tab, onToast } = paneProps
  const mobileBrowserPaneStyles = useThemedStyles(mobileBrowserPaneStylesSheet)
  const localPossible = useCanRenderBrowserLocally(client)
  // A page served into the app shell cannot host native views, so it asks the shell to draw them.
  const shell = useShellLocalBrowser()
  const drawing = useBrowserDrawing(localPossible)
  // How the user chose to draw this tab on its toolbar; the browser settings decide until then.
  const [picked, setPicked] = useState<MobileBrowserDrawing | null>(null)
  const [fullScreen, setFullScreen] = useState(false)
  // A served page's drawn tab opens in the shell's full screen when the user picked drawing from full screen.
  const [shellFullScreen, setShellFullScreen] = useState(false)
  // Bumped when the drawn tab must reopen: full screen came or went, or the tab came back from streaming.
  // A tab switch remounts this surface; the drawn tab reopens on the page it had reached, not the host's address.
  const [resume, setResume] = useState(() => ({
    url: rememberedDrawnBrowserUrl(hostId, worktreeId, tab.id) ?? tab.url,
    generation: 0
  }))
  // The drawn tab's page when the user switched to streaming; the streamed pane sends the host page there first.
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null)
  // Host files, custom schemes and local addresses (which WebKit loads past the proxy) stay streamed.
  const drawable = isPhoneDrawableBrowserUrl(tab.url) && !isProxyBypassedBrowserUrl(tab.url)
  // An undrawable page streams with no drawing menu, and the menu holds the only way out of full screen.
  useEffect(() => {
    if (!drawable) {
      // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: the host reports the page's address after it navigates; full screen must close once that address cannot be drawn, or the user has no exit.
      setFullScreen(false)
    }
  }, [drawable])
  // A new tab opens blank and learns its address from the host a moment later; reopen the drawn tab there. The drawn
  // tab does not report where it went, so later addresses are the host's page moving, not the tab's first page. The
  // shell keeps a placed view open and decides itself, so the placed view is not reopened here.
  const [openedAt] = useState(() => Date.now())
  const placesViews = shell.placed !== null
  useEffect(() => {
    if (isBlankBrowserUrl(tab.url) || Date.now() - openedAt > FIRST_ADDRESS_WAIT_MS) {
      return
    }
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: the host reports a new tab's first address asynchronously, and whether it still counts as the tab's first page depends on the clock, so this cannot be derived during render. The one stale frame shows the blank page the user is already looking at.
    setResume((current) =>
      isBlankBrowserUrl(current.url)
        ? { url: tab.url, generation: current.generation + (placesViews ? 0 : 1) }
        : current
    )
  }, [openedAt, placesViews, tab.url])
  const mode = drawable ? (picked ?? (localPossible ? drawing : null)) : 'stream'
  // The host serves one tunnel per connection, so it outlives the drawn tab moving in and out of full screen.
  const tunnel = useMobileBrowserLocalTunnel(client, hostId, worktreeId, mode === 'host')
  // The streamed pane and the drawn tab share the page's desktop or mobile layout.
  const viewMode = (): ReturnType<typeof getInitialMobileBrowserViewMode> =>
    getInitialMobileBrowserViewMode(worktreeId, tab.browserPageId, tab.url)

  const choose = (next: MobileBrowserDrawing): void => {
    if (next === 'stream' && mode !== 'stream') {
      setHandoffUrl(resume.url)
      forgetDrawnBrowserUrl(hostId, worktreeId, tab.id)
    }
    if (next !== 'stream' && (picked ?? mode) === 'stream') {
      // The streamed page is where the drawn tab picks up.
      setResume((current) => ({
        url: isBlankBrowserUrl(tab.url) ? current.url : tab.url,
        generation: current.generation + 1
      }))
    }
    setPicked(next)
  }
  // The drawn tab refused a local address; the host's page opens there instead. That page cannot be drawn, so the
  // stream has no drawing menu and with it no full-screen toggle: leave full screen rather than strand the user.
  const streamAt = (url: string): void => {
    forgetDrawnBrowserUrl(hostId, worktreeId, tab.id)
    setResume((current) => ({ ...current, url }))
    setHandoffUrl(url)
    setPicked('stream')
    setFullScreen(false)
  }
  const toggleFullScreen: MobileBrowserFullScreenToggle = {
    active: fullScreen,
    onToggle: () => {
      setResume((current) => ({ ...current, generation: current.generation + 1 }))
      setFullScreen((current) => !current)
    }
  }
  // The host's page is still where the drawn tab opened; send it to the page the user had reached.
  const drawnUrl = resume.url
  const onHostTunnelFailed = useCallback(
    (reason: string) => {
      forgetDrawnBrowserUrl(hostId, worktreeId, tab.id)
      setHandoffUrl(drawnUrl)
      setPicked('stream')
      onToast(failureMessage(reason))
    },
    [drawnUrl, hostId, onToast, tab.id, worktreeId]
  )
  const inFullScreen = (content: React.JSX.Element): React.JSX.Element =>
    fullScreen ? (
      <>
        <View style={mobileBrowserPaneStyles.root} />
        <MobileBrowserFullScreenFrame onRequestClose={toggleFullScreen.onToggle}>
          {content}
        </MobileBrowserFullScreenFrame>
      </>
    ) : (
      content
    )
  const streamed = (offer: ComponentProps<typeof MobileBrowserPane>['drawing']) =>
    inFullScreen(
      <MobileBrowserPane
        {...paneProps}
        bottomInset={fullScreen ? 0 : paneProps.bottomInset}
        drawing={drawable ? offer : undefined}
        resumeUrl={handoffUrl ?? undefined}
        onResumed={() => setHandoffUrl(null)}
      />
    )

  if (localPossible && client) {
    if (mode === null) {
      return <View style={mobileBrowserPaneStyles.root} />
    }
    if (mode === 'stream') {
      return streamed({ onDrawingChange: choose, fullScreen: toggleFullScreen })
    }
    return inFullScreen(
      <MobileLocalBrowser
        key={resume.generation}
        client={client}
        hostId={hostId}
        worktreeId={worktreeId}
        initialUrl={resume.url}
        initialNetwork={mode}
        tunnel={tunnel}
        onNetworkChange={choose}
        initialViewMode={viewMode()}
        onViewModeChange={(next) => saveMobileBrowserViewMode(worktreeId, tab.browserPageId, next)}
        onUrlChange={(url) => {
          rememberDrawnBrowserUrl(hostId, worktreeId, tab.id, url)
          setResume((current) => ({ ...current, url }))
        }}
        fullScreen={toggleFullScreen}
        // The proxy starts in milliseconds; streaming meanwhile would open a screencast only to drop it.
        pending={<View style={mobileBrowserPaneStyles.root} />}
        onStreamFromHost={(url) => (url ? streamAt(url) : choose('stream'))}
        onHostTunnelFailed={onHostTunnelFailed}
        onToast={onToast}
        {...(fullScreen
          ? {}
          : { bottomInset: paneProps.bottomInset, keyboardLift: paneProps.keyboardLift })}
      />
    )
  }

  const placed = shell.placed
  if (placed) {
    if (picked !== 'stream' && drawable) {
      // The shell draws full screen itself; the page streams there only after the user picks streaming in it.
      const onEnded = (
        ending: BridgeBrowserViewEnding,
        leftIn?: MobileBrowserViewMode,
        leftOn?: string
      ): void => {
        if (leftIn) {
          saveMobileBrowserViewMode(worktreeId, tab.browserPageId, leftIn)
        }
        if (leftOn && ending !== 'hidden') {
          setResume((current) => ({ ...current, url: leftOn }))
          setHandoffUrl(leftOn)
        }
        setShellFullScreen(false)
        if (ending !== 'hidden') {
          setPicked('stream')
          setFullScreen(ending === 'streamedFullScreen')
        }
      }
      return (
        <MobileBrowserPlacedLocal
          key={resume.generation}
          placed={placed}
          worktreeId={worktreeId}
          url={resume.url}
          viewMode={viewMode()}
          network={picked ?? undefined}
          fullScreen={shellFullScreen}
          onEnded={onEnded}
          onRefused={(error) => {
            setPicked('stream')
            onToast(failureMessage(error))
          }}
        />
      )
    }
    return streamed({
      onDrawingChange: (next) => {
        choose(next)
        // The shell takes the drawn tab full screen; the page holds its place inline under the shell's view.
        setShellFullScreen(fullScreen)
        setFullScreen(false)
      },
      fullScreen: toggleFullScreen
    })
  }
  const openFullScreen = shell.openFullScreen
  return (
    <MobileBrowserPane
      {...paneProps}
      drawing={
        openFullScreen && drawable
          ? {
              onDrawingChange: (next) => {
                if (next !== 'stream') {
                  void openFullScreen({ worktreeId, url: tab.url }).catch((error: unknown) =>
                    onToast(failureMessage(error))
                  )
                }
              },
              fullScreen: null
            }
          : undefined
      }
    />
  )
}

// The native app reads the browser settings itself; a served page leaves that to the shell.
function useBrowserDrawing(localPossible: boolean): MobileBrowserDrawing | null {
  const [drawing, setDrawing] = useState<MobileBrowserDrawing | null>(null)
  useEffect(() => {
    if (!localPossible) {
      return
    }
    let active = true
    void loadBrowserDrawing().then((saved) => {
      if (active) {
        setDrawing(saved)
      }
    })
    return () => {
      active = false
    }
  }, [localPossible])
  return drawing
}
