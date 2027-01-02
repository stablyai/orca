import type { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type { BrowserRoutePartitionIdentity } from '../partitions/browser-route-identity'
import type { BrowserRoutePreparedPageLedger } from './browser-route-prepared-page-ledger'
import type { BrowserRoutePageAuthority } from '../guest-authority/browser-route-page-authority'
import type {
  BrowserRouteElectronSession,
  BrowserRouteProxy,
  BrowserRouteProxyEndpoint,
  BrowserRouteViewer
} from './browser-route-session-policy'

export type BrowserRouteSessionHandle = Readonly<{
  partition: string
  release: () => void
}>

export type BrowserRoutePreparePageInput = Readonly<{
  profileMetadata?: BrowserClientProfileMetadata
  identity: BrowserRoutePartitionIdentity
  /** Older-build identity retained for downgrade-compatible binding. */
  compatibleIdentity?: BrowserRoutePartitionIdentity
  legacyIdentity?: BrowserRoutePartitionIdentity
  storageScope: string
  browserPageId: string
  pageHostGeneration: number
  rendererWebContentsId: number
  proxy: BrowserRouteProxy
  /** Whose computer the page browses for; absent, one of this user's own. */
  viewer?: BrowserRouteViewer
}>

export type BrowserRouteSessionRekey = Readonly<{
  page: BrowserRoutePageAuthority
  routeSession: BrowserRouteSessionHandle
}>

export type PreparedBrowserRoutePartition = {
  partition: string
  bindingFingerprint: string
  browserProfileId: string
  proxy: BrowserRouteProxy
  viewer: BrowserRouteViewer
  applied?: BrowserRouteProxyEndpoint
  applying?: Promise<void>
  session: BrowserRouteElectronSession
  pages: BrowserRoutePreparedPageLedger
}

export type PendingBrowserRoutePartition = {
  partition: string
  bindingFingerprint: string
  proxy: BrowserRouteProxy
  viewer: BrowserRouteViewer
  promise: Promise<PreparedBrowserRoutePartition>
  state: PreparedBrowserRoutePartition | null
  waiters: number
  admitted: boolean
}
