import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { loadBrowserDrawing, type MobileLocalBrowserNetwork } from '../storage/preferences'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileBrowserViewMode } from './screencast/browser-screencast-request-parameters'
import { PHONE_NETWORK_BROWSER_STORE_ID } from './mobile-browser-local-proxy'
import { MobileLocalBrowserPane } from './MobileLocalBrowserPane'
import {
  useMobileBrowserLocalTunnel,
  type MobileBrowserLocalTunnel
} from './use-mobile-browser-local-tunnel'

type Props = {
  client: RpcClient | null
  hostId: string
  worktreeId: string
  initialUrl: string
  // Read from the browser settings when absent; a tab set to stream that asks to be drawn goes through the host.
  initialNetwork?: MobileLocalBrowserNetwork
  initialViewMode: MobileBrowserViewMode
  // The host holds one tunnel per connection, so views drawn side by side (inline and full screen) share one.
  tunnel?: MobileBrowserLocalTunnel
  onViewModeChange?: (mode: MobileBrowserViewMode) => void
  onNetworkChange?: (network: MobileLocalBrowserNetwork) => void
  fullScreen: ComponentProps<typeof MobileLocalBrowserPane>['fullScreen']
  // Shown until the saved network is read and, through the host, until the tunnel is up.
  pending: ReactNode
  onStreamFromHost: (url?: string) => void
  // The tunnel through the host failed; the phone's network still works.
  onHostTunnelFailed: (reason: string) => void
  onUrlChange?: (url: string) => void
  onToast: (message: string, durationMs?: number) => void
  bottomInset?: number
  keyboardLift?: number
}

/** A phone-drawn tab on the network the browser settings pick; the toolbar can switch it for this tab. */
export function MobileLocalBrowser({
  client,
  hostId,
  worktreeId,
  initialUrl,
  initialNetwork,
  initialViewMode,
  tunnel,
  onViewModeChange,
  onNetworkChange,
  fullScreen,
  pending,
  onStreamFromHost,
  onHostTunnelFailed,
  onUrlChange,
  onToast,
  bottomInset,
  keyboardLift
}: Props): React.JSX.Element {
  const [network, setNetwork] = useState<MobileLocalBrowserNetwork | null>(initialNetwork ?? null)
  const [viewMode, setViewMode] = useState(initialViewMode)
  // Switching network or layout remounts the web view, which then reopens the page it was on.
  const currentUrl = useRef(initialUrl)
  const [resumeUrl, setResumeUrl] = useState(initialUrl)
  const own = useMobileBrowserLocalTunnel(client, hostId, worktreeId, network === 'host' && !tunnel)
  const local = tunnel ?? own

  useEffect(() => {
    if (initialNetwork) {
      return
    }
    let active = true
    void loadBrowserDrawing().then((saved) => {
      if (active) {
        setNetwork((current) => current ?? (saved === 'phone' ? 'phone' : 'host'))
      }
    })
    return () => {
      active = false
    }
  }, [initialNetwork])

  const failure = network === 'host' && local.status === 'failed' ? local.message : null
  useEffect(() => {
    if (failure !== null) {
      onHostTunnelFailed(failure)
    }
  }, [failure, onHostTunnelFailed])

  // A restarted tunnel can bring another store and with it a new web view, which reopens the page the user was on.
  const waitingForTunnel = network === 'host' && local.status !== 'ready'
  useEffect(() => {
    if (waitingForTunnel) {
      setResumeUrl(currentUrl.current)
    }
  }, [waitingForTunnel])

  if (network === null) {
    return <>{pending}</>
  }
  const ready =
    network === 'phone'
      ? { proxyKey: '', storeId: PHONE_NETWORK_BROWSER_STORE_ID }
      : local.status === 'ready'
        ? local
        : null
  if (!ready) {
    return <>{pending}</>
  }
  return (
    <MobileLocalBrowserPane
      // A web view keeps the store it was created with, so another store needs another view.
      key={`${network}:${viewMode}:${ready.storeId}`}
      network={network}
      proxyKey={ready.proxyKey}
      storeId={ready.storeId}
      initialUrl={resumeUrl}
      viewMode={viewMode}
      onViewModeChange={(next) => {
        if (next === viewMode) {
          return
        }
        setResumeUrl(currentUrl.current)
        setViewMode(next)
        onViewModeChange?.(next)
      }}
      fullScreen={fullScreen}
      onStreamFromHost={onStreamFromHost}
      onNetworkChange={(next) => {
        if (next === network) {
          return
        }
        setResumeUrl(currentUrl.current)
        setNetwork(next)
        onNetworkChange?.(next)
      }}
      onUrlChange={(url) => {
        currentUrl.current = url
        onUrlChange?.(url)
      }}
      onToast={onToast}
      bottomInset={bottomInset}
      keyboardLift={keyboardLift}
    />
  )
}
