import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core'
import type { ComponentType, RefAttributes } from 'react'
import type { NativeSyntheticEvent, ViewProps } from 'react-native'

export type ProxiedBrowserProxyEvents = {
  // A web view asked the proxy for a connection; answer with proxyAccept or proxyReject.
  onProxyOpen: (event: { proxy: string; connection: number; host: string; port: number }) => void
  onProxyData: (event: { connection: number; data: string }) => void
  // The page finished sending on this connection.
  onProxyEnd: (event: { connection: number }) => void
  onProxyClosed: (event: { connection: number }) => void
  // The web view took this many bytes of a proxyWrite.
  onProxyWritten: (event: { connection: number; bytes: number }) => void
}

export type OrcaProxiedBrowserModule = {
  // iOS 17+: older systems cannot point a web view at a proxy.
  isSupported(): boolean
  /** Loopback SOCKS5 port for this proxy key, started once per app launch. */
  startProxy(key: string): Promise<number>
  stopProxy(key: string): Promise<void>
  proxyAccept(connection: number): void
  proxyReject(connection: number): void
  proxyWrite(connection: number, data: Uint8Array): void
  // The destination finished sending.
  proxyEnd(connection: number): void
  // Stop reading the page while the host has no room for its bytes; proxyResume reads again.
  proxyPause(connection: number): void
  proxyResume(connection: number): void
  // This many bytes of onProxyData were taken; the proxy stops reading the page when too many are waiting.
  proxyTook(connection: number, bytes: number): void
  // The destination closed cleanly: close once the page has read everything already written.
  proxyFinish(connection: number): void
  // Close now and drop whatever the page has not read.
  proxyClose(connection: number): void
  addListener<E extends keyof ProxiedBrowserProxyEvents>(
    event: E,
    listener: ProxiedBrowserProxyEvents[E]
  ): { remove: () => void }
}

/** Null in a binary built before the module existed, and on Android. */
export const OrcaProxiedBrowser =
  requireOptionalNativeModule<OrcaProxiedBrowserModule>('OrcaProxiedBrowser')

export type ProxiedBrowserNavigationState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  progress: number
  error?: string
}

export type OrcaProxiedBrowserViewProps = ViewProps & {
  /** The startProxy key whose proxy carries this view's traffic; the view waits until it is running. */
  proxyKey: string
  /** UUID naming the cookie and storage jar, so sign-ins persist per host. */
  storeId: string
  url: string
  /** Read when the view mounts: true loads on the phone's own network and ignores proxyKey. */
  direct?: boolean
  /** Read when the view mounts: true asks pages for their desktop layout. */
  desktopSite?: boolean
  onNavigationState?: (event: NativeSyntheticEvent<ProxiedBrowserNavigationState>) => void
  /** The view refused a page on a loopback or private address, which WebKit would load past the proxy. */
  onLocalDestination?: (event: NativeSyntheticEvent<{ url: string }>) => void
}

export type OrcaProxiedBrowserViewHandle = {
  // Loads an entered address, even one the view loaded before following links away from it.
  load: (url: string) => Promise<void>
  goBack: () => Promise<void>
  goForward: () => Promise<void>
  reload: () => Promise<void>
  stopLoading: () => Promise<void>
}

let view: ComponentType<
  OrcaProxiedBrowserViewProps & RefAttributes<OrcaProxiedBrowserViewHandle>
> | null = null

// Resolve lazily: requiring a view manager the binary lacks throws.
export function orcaProxiedBrowserView(): ComponentType<
  OrcaProxiedBrowserViewProps & RefAttributes<OrcaProxiedBrowserViewHandle>
> {
  view ??= requireNativeViewManager<
    OrcaProxiedBrowserViewProps & RefAttributes<OrcaProxiedBrowserViewHandle>
  >('OrcaProxiedBrowser')
  return view
}
