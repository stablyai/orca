import type {
  BrowserClientHostedPageInventory,
  BrowserClientHostCommandEvent,
  BrowserClientHostLeaseAuthority
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserClientPopupStateSnapshot } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RemoteRuntimeSubscriptionOptions } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'

export type PairedRuntimeBrowserHostLeaseOptions = {
  environmentId?: string
  connection: PairedRuntimeConnection
  authorityRuntimeId: string
  browserHostClientId: string
  hostCapabilities: readonly string[]
  pageCommandProtocolVersion?: 1
  pageInventoryProtocolVersion?: 1
  pageReconciliationProtocolVersion?: 1
  leaseReconnectProtocolVersion?: 1
  fileChannelProtocolVersion?: 1
  getPageInventory?: () => readonly BrowserClientHostedPageInventory[]
  getPopupInventory?: () => readonly BrowserClientPopupStateSnapshot[]
  onPageCommand?: (
    command: BrowserClientHostCommandEvent
  ) => BrowserClientHostCommandResult | Promise<BrowserClientHostCommandResult>
  onCommandResultSettled?: (
    command: BrowserClientHostCommandEvent,
    result: BrowserClientHostCommandResult
  ) => void
  onAuthority?: (
    authority: BrowserClientHostLeaseAuthority,
    attachedPopups?: readonly BrowserClientPopupStateSnapshot[]
  ) => void
  onTransportLost?: (error: Error) => void
  onReconnected?: (
    authority: BrowserClientHostLeaseAuthority,
    attachedPopups?: readonly BrowserClientPopupStateSnapshot[]
  ) => void
  reconnectGraceMs?: number
  reconnectRetryDelayMs?: number
  maxConcurrentCommandResults?: number
  maxUnsettledCommandResults?: number
  timeoutMs?: number
  subscription?: RemoteRuntimeSubscriptionOptions
  onError?: (error: Error) => void
}
