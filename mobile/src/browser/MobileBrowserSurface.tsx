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
import { useDrawnTabPage, useRelayHandoff, useRememberDrawnTabPage } from './use-drawn-tab-page'
import { rememberDrawnBrowserUrl } from './drawn-browser-url-memory'
import { useDrawnPageHandoff } from './use-resumed-drawn-page'
import {
  useCanRenderBrowserLocally,
  useMobileBrowserLocalTunnel
} from './use-mobile-browser-local-tunnel'
import { errorMessage } from '../../../src/shared/errors/error-message'

type Props = ComponentProps<typeof MobileBrowserPane> & { hostId: string }

function failureMessage(error: unknown): string {
  return translate('browser.surface.localFailed', 'Streaming from the host: {{reason}}', {
    reason: errorMessage(error)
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
  const drawnTab = {
    hostId,
    worktreeId,
    tabId: tab.id,
    hostUrl: tab.url,
    localPossible,
    placesViews: shell.placed !== null
  }
  const { page: resume, setPage: setResume, forget: forgetDrawnPage } = useDrawnTabPage(drawnTab)
  // The drawn tab's page when the tab switched to streaming; the streamed pane sends the host page there.
  // Until the host is there, the tab keeps its drawn page, so a tab switch in between does not lose it.
  const { handoff, handOver, endHandoff } = useDrawnPageHandoff(forgetDrawnPage)
  // Host files, custom schemes and local addresses (which WebKit loads past the proxy) stay streamed.
  const drawable = isPhoneDrawableBrowserUrl(tab.url) && !isProxyBypassedBrowserUrl(tab.url)
  // An undrawable page streams with no drawing menu, and the menu holds the only way out of full screen.
  useEffect(() => {
    if (!drawable) {
      // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- Why: the host reports the page's address after it navigates; full screen must close once that address cannot be drawn, or the user has no exit.
      setFullScreen(false)
    }
  }, [drawable])
  const preferred = drawing === 'stream' ? drawing : drawing && (resume.network ?? drawing)
  const mode = drawable ? (picked ?? (localPossible ? preferred : null)) : 'stream'
  const drawnOn = localPossible && mode !== 'stream' ? mode : null
  useRememberDrawnTabPage(drawnOn, drawnTab, resume.url)
  useRelayHandoff(drawnOn, drawnTab, resume.url, handOver)
  // The host serves one tunnel per connection, so it outlives the drawn tab moving in and out of full screen.
  const tunnel = useMobileBrowserLocalTunnel(client, hostId, worktreeId, mode === 'host')
  // The streamed pane and the drawn tab share the page's desktop or mobile layout.
  const viewMode = (): ReturnType<typeof getInitialMobileBrowserViewMode> =>
    getInitialMobileBrowserViewMode(worktreeId, tab.browserPageId, tab.url)

  const choose = (next: MobileBrowserDrawing): void => {
    if (next === 'stream' && mode !== 'stream') {
      handOver(resume.url)
    }
    if (next !== 'stream' && (picked ?? mode) === 'stream') {
      // The streamed page is where the drawn tab picks up, and a handoff that never reached the host is out of date.
      handOver(null)
      setResume((current) => ({
        url: isBlankBrowserUrl(tab.url) ? current.url : tab.url,
        generation: current.generation + 1,
        network: null
      }))
    }
    setPicked(next)
  }
  // The drawn tab refused a local address; the host's page opens there instead. That page cannot be drawn, so the
  // stream has no drawing menu and with it no full-screen toggle: leave full screen rather than strand the user.
  const streamAt = (url: string): void => {
    setResume((current) => ({ ...current, url }))
    handOver(url)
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
      handOver(drawnUrl)
      setPicked('stream')
      onToast(failureMessage(reason))
    },
    [drawnUrl, handOver, onToast]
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
        handoff={handoff}
        onResumed={endHandoff}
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
        onUrlChange={(url) => setResume((current) => ({ ...current, url }))}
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
        // Older shells also report the page when the view was only hidden.
        if (leftOn && ending !== 'hidden' && ending !== 'replaced') {
          setResume((current) => ({ ...current, url: leftOn }))
          handOver(leftOn)
          // Kept until the host has it, like a page this surface draws itself.
          rememberDrawnBrowserUrl(hostId, worktreeId, tab.id, {
            url: leftOn,
            hostUrl: tab.url,
            network: 'host'
          })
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
          tabId={tab.id}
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
      handoff={handoff}
      onResumed={endHandoff}
      drawing={
        openFullScreen && drawable
          ? {
              onDrawingChange: (next) => {
                if (next !== 'stream') {
                  void openFullScreen({ worktreeId, url: tab.url, network: next }).catch(
                    (error: unknown) => onToast(failureMessage(error))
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
