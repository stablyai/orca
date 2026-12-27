import type { BrowserClientInitializationOwner } from '../commands/browser-client-host-command-state'
import type {
  BrowserClientHostedPageInventory,
  BrowserClientHostCommandEvent,
  BrowserClientHostLeaseAuthority
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { isBrowserClientHostAuthorityReplaced } from './browser-client-host-authority-replacement'
import { BrowserClientHostAuthorityReplacementWait } from './browser-client-host-authority-replacement-wait'
import {
  asCompositionError,
  closeBrowserClientHostComposition,
  fenceBrowserClientHostComposition,
  retireComposedPage
} from './paired-runtime-browser-client-host-teardown'
import type { BrowserClientPageNetworkRoute } from '../../network/client-routes/browser-client-page-network-route'
import type { BrowserClientPageAuthorityIdentity as BrowserClientHostAuthorityTransitionInput } from '../../client-pages/execution/browser-client-page-command-executor-dependencies'
import {
  type ComposedBrowserClientNetworkRoutes,
  PairedRuntimeBrowserClientHostRouteSets
} from './paired-runtime-browser-client-host-route-sets'

type ComposedPageExecutor = {
  handle(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    closeInitialization?: BrowserClientInitializationOwner['close']
  ): Promise<BrowserClientHostCommandResult>
  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean>
  hasUnresolvedPage(browserPageId: string, pageHostGeneration: number): boolean
  hostsPage(browserPageId: string): boolean
  snapshotPageInventory(): readonly BrowserClientHostedPageInventory[]
  beginAuthorityTransition(): void
  completeAuthorityTransition(input: BrowserClientHostAuthorityTransitionInput): void
  whenWakesSettled?(): Promise<void>
  fenceNavigation(): void
  close(): Promise<void>
}

type ComposedClientHost = {
  start(): Promise<BrowserClientHostLeaseAuthority>
  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean>
  forgetPage(browserPageId: string, pageHostGeneration: number): boolean
  whenHandlersSettled(): Promise<void>
  refreshPageInventory(): Promise<void>
  close(error?: Error): Promise<boolean>
}

type ClientHostCallbacks = {
  handler(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    closeInitialization?: BrowserClientInitializationOwner['close']
  ): Promise<BrowserClientHostCommandResult>
  onAuthority(authority: BrowserClientHostLeaseAuthority): void
  getPageInventory(): readonly BrowserClientHostedPageInventory[]
  onError(error: Error): void
  onTransportLost(error: Error): void
  onReconnected(authority: BrowserClientHostLeaseAuthority): void
}

type PairedRuntimeBrowserClientHostCompositionOptions<
  Start extends BrowserClientHostAuthorityTransitionInput
> = {
  initialInput: Start
  createRoutes(
    input: Start,
    authority: BrowserClientHostLeaseAuthority
  ): ComposedBrowserClientNetworkRoutes
  createExecutor(
    input: Start,
    options: {
      retainNetworkRoute(
        executionHostKey: string,
        signal: AbortSignal
      ): Promise<BrowserClientPageNetworkRoute>
      onPageUnavailable(browserPageId: string, pageHostGeneration: number): void
    }
  ): ComposedPageExecutor
  createHost(input: Start, callbacks: ClientHostCallbacks): ComposedClientHost
  onError?: (error: Error) => void
  /** A command or inventory refresh settled; the host may have just become idle. */
  onActivitySettled?: () => void
  /** Runs before teardown to relinquish composition ownership. */
  onClosing?: () => void
  createAuthorityReplacementWait?: () => BrowserClientHostAuthorityReplacementWait
}

export class PairedRuntimeBrowserClientHostComposition<
  Start extends BrowserClientHostAuthorityTransitionInput
> {
  private readonly executor: ComposedPageExecutor
  private host: ComposedClientHost
  private readonly routeSets: PairedRuntimeBrowserClientHostRouteSets<Start>
  private startPromise: Promise<BrowserClientHostLeaseAuthority> | null = null
  private closePromise: Promise<boolean> | null = null
  private deferredExecutorClose: Promise<void> | null = null
  private hostGeneration = 0
  private closed = false
  private errorReported = false
  private inventoryRefreshPromise: Promise<void> | null = null
  private commandsInFlight = 0
  private readonly authorityReplacementWait: BrowserClientHostAuthorityReplacementWait

  constructor(private readonly options: PairedRuntimeBrowserClientHostCompositionOptions<Start>) {
    this.authorityReplacementWait =
      options.createAuthorityReplacementWait?.() ?? new BrowserClientHostAuthorityReplacementWait()
    this.routeSets = new PairedRuntimeBrowserClientHostRouteSets({
      createRoutes: options.createRoutes,
      onRecoveryError: (error) => this.handleHostError(error),
      onCleanupError: (error) => this.handleHostError(error)
    })
    this.executor = options.createExecutor(options.initialInput, {
      retainNetworkRoute: (key, signal) => this.routeSets.retain(key, signal),
      onPageUnavailable: () => this.requestPageInventoryRefresh()
    })
    this.host = this.createHost(options.initialInput, false)
  }

  start(): Promise<BrowserClientHostLeaseAuthority> {
    if (this.closed) {
      return Promise.reject(new Error('paired_runtime_browser_client_host_composition_closed'))
    }
    this.startPromise ??= this.host.start()
    return this.startPromise
  }

  replaceAuthority(input: Start): Promise<BrowserClientHostLeaseAuthority> {
    if (this.closed) {
      return Promise.reject(new Error('paired_runtime_browser_client_host_composition_closed'))
    }
    const error = new Error('Browser client host runtime authority was replaced')
    this.authorityReplacementWait.cancel()
    this.hostGeneration += 1
    try {
      this.routeSets.retireCurrent(error)
      this.executor.beginAuthorityTransition()
    } catch (transitionError) {
      return Promise.reject(transitionError)
    }
    this.startPromise = this.finishAuthorityReplacement(input, error)
    return this.startPromise
  }

  hostsPage(browserPageId: string): boolean {
    return !this.closed && this.executor.hostsPage(browserPageId)
  }

  /** No page (live, creating, freed or failed), command or inventory refresh: the lease is held
   *  while it hosts pages and released two minutes after the last one. On a WSL host it is
   *  idle-passive and never holds the host awake. */
  isIdle(): boolean {
    const quiet = !this.closed && this.commandsInFlight === 0 && !this.inventoryRefreshPromise
    return quiet && this.executor.snapshotPageInventory().length === 0
  }

  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean> {
    const host = () => this.host
    return retireComposedPage(this.closed, host, this.executor, browserPageId, pageHostGeneration)
  }

  close(error = new Error('Browser client host composition is closed')): Promise<boolean> {
    if (!this.closed) {
      this.closed = true
      this.authorityReplacementWait.cancel()
      this.hostGeneration += 1
      try {
        this.options.onClosing?.()
      } catch (closingError) {
        this.reportCleanupError(asCompositionError(closingError))
      }
      fenceBrowserClientHostComposition(this.routeSets, this.executor, error, (fenceError) =>
        this.reportCleanupError(fenceError)
      )
    }
    this.closePromise ??= this.closeComposition(error)
    return this.closePromise
  }

  async whenClosed(): Promise<void> {
    if (!this.closePromise) {
      throw new Error('paired_runtime_browser_client_host_composition_open')
    }
    // A failed close can still have page teardown running behind unsettled handlers.
    await this.closePromise.finally(() => this.deferredExecutorClose)
  }

  private createHost(input: Start, requiresReconciliation: boolean): ComposedClientHost {
    const generation = ++this.hostGeneration
    let publishedInventory: readonly BrowserClientHostedPageInventory[] | null = null
    return this.options.createHost(input, {
      handler: (event, signal, close) => this.handleCommand(generation, event, signal, close),
      getPageInventory: () => {
        if (this.hostGeneration !== generation) {
          return []
        }
        publishedInventory = this.executor.snapshotPageInventory()
        return publishedInventory
      },
      onAuthority: (authority) => {
        if (this.hostGeneration === generation) {
          if (
            requiresReconciliation &&
            publishedInventory?.length &&
            authority.pageReconciliationProtocolVersion !== 1
          ) {
            throw new Error('browser_client_page_reconciliation_unsupported')
          }
          this.routeSets.activate(input, authority)
        }
      },
      onTransportLost: (error) => {
        if (this.hostGeneration === generation) {
          this.routeSets.suspend(error)
        }
      },
      onReconnected: (authority) => {
        if (this.hostGeneration === generation) {
          this.routeSets.reconnect(authority)
        }
      },
      // Delay replacement errors: handleHostError closes the composition and latches errorReported.
      onError: (error) => {
        const fatal = (): void => {
          if (!this.closed && this.hostGeneration === generation) {
            this.handleHostError(error)
          }
        }
        if (this.hostGeneration !== generation) {
          return
        }
        if (this.closed || !isBrowserClientHostAuthorityReplaced(error)) {
          this.handleHostError(error)
          return
        }
        this.authorityReplacementWait.arm(fatal)
      }
    })
  }

  private async finishAuthorityReplacement(
    input: Start,
    error: Error
  ): Promise<BrowserClientHostLeaseAuthority> {
    const previousHost = this.host
    if (!(await previousHost.close(error))) {
      await previousHost.whenHandlersSettled()
    }
    await this.executor.whenWakesSettled?.()
    if (this.closed) {
      throw new Error('paired_runtime_browser_client_host_composition_closed')
    }
    this.executor.completeAuthorityTransition(input)
    this.host = this.createHost(input, true)
    return this.host.start()
  }

  private async handleCommand(
    generation: number,
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    closeInitialization?: BrowserClientInitializationOwner['close']
  ): Promise<BrowserClientHostCommandResult> {
    if (this.hostGeneration !== generation) {
      throw new Error('browser_client_host_command_aborted')
    }
    this.commandsInFlight += 1
    try {
      await this.routeSets.waitForRecovery(signal)
      if (this.closed || signal.aborted || this.hostGeneration !== generation) {
        throw new Error('browser_client_host_command_aborted')
      }
      return await this.executor.handle(event, signal, closeInitialization)
    } finally {
      this.commandsInFlight -= 1
      this.options.onActivitySettled?.()
    }
  }

  private requestPageInventoryRefresh(): void {
    if (this.closed || this.inventoryRefreshPromise) {
      return
    }
    const refresh = this.host.refreshPageInventory()
    this.inventoryRefreshPromise = refresh
    void refresh
      .catch((error) => this.handleHostError(asCompositionError(error)))
      .finally(() => {
        if (this.inventoryRefreshPromise === refresh) {
          this.inventoryRefreshPromise = null
          this.options.onActivitySettled?.()
        }
      })
  }

  private closeComposition(error: Error): Promise<boolean> {
    return closeBrowserClientHostComposition({
      host: this.host,
      executor: this.executor,
      routeSets: this.routeSets,
      error,
      deferExecutorClose: (close) => {
        this.deferredExecutorClose = close
      },
      reportCleanupError: (cleanupError) => this.reportCleanupError(cleanupError)
    })
  }

  private handleHostError(error: Error): void {
    void this.close(error).catch((closeError) => this.reportError(asCompositionError(closeError)))
    this.reportError(error)
  }

  private reportError(error: Error): void {
    if (this.errorReported) {
      return
    }
    this.errorReported = true
    this.reportCleanupError(error)
  }

  private reportCleanupError(error: Error): void {
    try {
      this.options.onError?.(error)
    } catch {}
  }
}
