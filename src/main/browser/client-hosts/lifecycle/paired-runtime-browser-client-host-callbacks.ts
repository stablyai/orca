import type { BrowserClientPageNetworkRoute } from '../../network/client-routes/browser-client-page-network-route'
import type {
  BrowserClientHostedPageInventory,
  BrowserClientHostCommandEvent,
  BrowserClientHostLeaseAuthority
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserClientPopupStateSnapshot } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import type { BrowserClientInitializationOwner } from '../commands/browser-client-host-command-state'
import { isBrowserClientHostAuthorityReplaced } from './browser-client-host-authority-replacement'
import type { BrowserClientHostAuthorityReplacementWait } from './browser-client-host-authority-replacement-wait'
import type { PairedRuntimeBrowserClientHostRouteSets } from './paired-runtime-browser-client-host-route-sets'
import type { BrowserClientPageAuthorityIdentity as BrowserClientHostAuthorityTransitionInput } from '../../client-pages/execution/browser-client-page-command-executor-dependencies'

export type ComposedPageExecutor = {
  handle(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    closeInitialization?: BrowserClientInitializationOwner['close']
  ): Promise<BrowserClientHostCommandResult>
  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean>
  hasUnresolvedPage(browserPageId: string, pageHostGeneration: number): boolean
  hostsPage(browserPageId: string): boolean
  snapshotPageInventory(): readonly BrowserClientHostedPageInventory[]
  snapshotPopupInventory?(): readonly BrowserClientPopupStateSnapshot[]
  republishPagePopups?(browserPageId: string, pageHostGeneration: number): void
  beginAuthorityTransition(): void
  completeAuthorityTransition(input: BrowserClientHostAuthorityTransitionInput): void
  whenWakesSettled?(): Promise<void>
  fenceNavigation(): void
  close(): Promise<void>
}

export type ClientHostCallbacks = {
  handler(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    closeInitialization?: BrowserClientInitializationOwner['close']
  ): Promise<BrowserClientHostCommandResult>
  onAuthority(authority: BrowserClientHostLeaseAuthority): void
  onCommandResultSettled(
    command: BrowserClientHostCommandEvent,
    result: BrowserClientHostCommandResult
  ): void
  getPageInventory(): readonly BrowserClientHostedPageInventory[]
  getPopupInventory(): readonly BrowserClientPopupStateSnapshot[]
  onError(error: Error): void
  onTransportLost(error: Error): void
  onReconnected(authority: BrowserClientHostLeaseAuthority): void
}

export function buildComposedClientHostCallbacks<
  Start extends BrowserClientHostAuthorityTransitionInput
>(context: {
  input: Start
  generation: number
  requiresReconciliation: boolean
  isCurrentGeneration: () => boolean
  isClosed: () => boolean
  executor: ComposedPageExecutor
  routeSets: PairedRuntimeBrowserClientHostRouteSets<Start>
  authorityReplacementWait: BrowserClientHostAuthorityReplacementWait
  handleCommand: ClientHostCallbacks['handler']
  handleHostError: (error: Error) => void
  retainNetworkRoute?: (
    executionHostKey: string,
    signal: AbortSignal
  ) => Promise<BrowserClientPageNetworkRoute>
}): ClientHostCallbacks {
  let publishedInventory: readonly BrowserClientHostedPageInventory[] | null = null
  return {
    handler: context.handleCommand,
    onCommandResultSettled: (command, result) => {
      if (
        context.isCurrentGeneration() &&
        command.command.type === 'reclaimPage' &&
        result.status === 'completed'
      ) {
        context.executor.republishPagePopups?.(command.browserPageId, command.pageHostGeneration)
      }
    },
    getPageInventory: () => {
      if (!context.isCurrentGeneration()) {
        return []
      }
      publishedInventory = context.executor.snapshotPageInventory()
      return publishedInventory
    },
    getPopupInventory: () =>
      context.isCurrentGeneration() ? (context.executor.snapshotPopupInventory?.() ?? []) : [],
    onAuthority: (authority) => {
      if (context.isCurrentGeneration()) {
        if (
          context.requiresReconciliation &&
          publishedInventory?.length &&
          authority.pageReconciliationProtocolVersion !== 1
        ) {
          throw new Error('browser_client_page_reconciliation_unsupported')
        }
        context.routeSets.activate(context.input, authority)
      }
    },
    onTransportLost: (error) => {
      if (context.isCurrentGeneration()) {
        context.routeSets.suspend(error)
      }
    },
    onReconnected: (authority) => {
      if (context.isCurrentGeneration()) {
        context.routeSets.reconnect(authority)
      }
    },
    // Delay replacement errors: handleHostError closes the composition and latches errorReported.
    onError: (error) => {
      const fatal = (): void => {
        if (!context.isClosed() && context.isCurrentGeneration()) {
          context.handleHostError(error)
        }
      }
      if (!context.isCurrentGeneration()) {
        return
      }
      if (context.isClosed() || !isBrowserClientHostAuthorityReplaced(error)) {
        context.handleHostError(error)
        return
      }
      context.authorityReplacementWait.arm(fatal)
    }
  }
}
