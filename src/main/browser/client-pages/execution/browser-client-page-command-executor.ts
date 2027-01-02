import { ExecutionTracker } from '../lifecycle/browser-client-page-relocation'
import type { BrowserClientInitializationOwner } from '../../client-hosts/commands/browser-client-host-command-state'
import { BrowserClientExecutorPageCreation } from './browser-client-executor-page-creation'
import { BrowserClientPageInitializations } from './browser-client-page-initializations'
import {
  closeBrowserClientExecutor,
  cleanupBrowserClientExecutorPage
} from './browser-client-page-executor-close'
import { BrowserClientProfileSwitches } from '../lifecycle/browser-client-page-profile-switch'
import { routeBrowserClientPageCommand } from './browser-client-page-command-routing'
import {
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES,
  type BrowserClientHostedPageInventory,
  type BrowserClientHostCommandEvent
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientAutomationResult as BrowserClientHostCommandResult } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserClientPageRendererIdentity } from '#shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { browserClientPageCommandFailure } from './browser-client-page-command-failure'
import { BrowserClientPageNavigationFence } from '../lifecycle/browser-client-page-navigation-fence'
import {
  BrowserClientPageMemorySaver,
  hostedPageMap
} from '../lifecycle/browser-client-page-memory-saver'
import { registerBrowserClientPageMemoryOwner } from '../lifecycle/browser-client-page-memory-registry'
import { assertExecutionHostRouteNotSuperseded } from '../lifecycle/browser-client-page-execution-host-supersession'
import {
  findBrowserClientPageByWebContentsId,
  retainedBrowserClientPageCookieJar,
  retireBrowserClientRetainedPage,
  type BrowserClientRetainedPage
} from '../lifecycle/browser-client-page-retained-state'
import { snapshotBrowserClientPageInventoryList } from '../lifecycle/browser-client-page-inventory'
import { BrowserClientPageMetadataPublisher } from '../lifecycle/browser-client-page-metadata-publisher'
import {
  pageAuthorityIdentity,
  type BrowserClientPageAuthorityIdentity,
  type BrowserClientPageCommandExecutorDependencies
} from './browser-client-page-command-executor-dependencies'

export class BrowserClientPageCommandExecutor {
  private readonly commands?: ExecutionTracker
  private readonly maxPages: number
  private readonly pages: Map<string, BrowserClientRetainedPage>
  private readonly creatingPages = new Map<string, BrowserClientHostedPageInventory>()
  private readonly failedPages = new Map<string, BrowserClientHostedPageInventory>()
  private readonly initializers: BrowserClientPageInitializations
  private readonly profileSwitches = new BrowserClientProfileSwitches()
  private readonly navigationFence = new BrowserClientPageNavigationFence()
  private readonly memorySaver: BrowserClientPageMemorySaver
  private readonly releaseMemoryOwner: () => void
  readonly pageMetadata: BrowserClientPageMetadataPublisher
  private closePromise: Promise<void> | null = null
  private closingPageAttempts?: Map<BrowserClientRetainedPage, Promise<void>>
  private authority: BrowserClientPageAuthorityIdentity
  private authorityTransitioning = false
  private closed = false
  private readonly assertAvailable = (): void =>
    this.navigationFence.assertAvailable(this.closed || this.authorityTransitioning)

  constructor(
    private readonly dependencies: BrowserClientPageCommandExecutorDependencies & {
      onMembershipChange?(page: string, held: boolean): void
    }
  ) {
    const { onMembershipChange } = dependencies
    this.commands = onMembershipChange && new ExecutionTracker()
    const known = onMembershipChange && new Set<string>()
    const changed = known
      ? (page: string) => {
          const command = this.commands?.isActive(page)
          queueMicrotask(() => {
            const held = this.hostsPage(page)
            if (this.closed || held === known.has(page)) {
              return
            }
            if (held) {
              known.add(page)
            } else {
              known.delete(page)
            }
            if (!command) {
              onMembershipChange(page, held)
            }
          })
        }
      : undefined
    this.pages = hostedPageMap(changed)
    this.maxPages = dependencies.maxPages ?? BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES
    if (
      !Number.isInteger(this.maxPages) ||
      this.maxPages < 1 ||
      this.maxPages > BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES
    ) {
      throw new Error('browser_client_page_limit_invalid')
    }
    this.authority = pageAuthorityIdentity(dependencies)
    const cleanupPage = (page: BrowserClientRetainedPage) => this.cleanupPage(page)
    this.initializers = new BrowserClientPageInitializations(
      this.pages,
      this.failedPages,
      dependencies.routeWebContents,
      cleanupPage,
      {
        assertAvailable: this.assertAvailable,
        admitDeferredPage: (id, entry) => this.memorySaver.admitDeferred(id, entry),
        settleDeferredPage: (id) => this.memorySaver.settleDeferred(id)
      }
    )
    this.memorySaver = new BrowserClientPageMemorySaver({
      changed,
      pages: this.pages,
      creatingPages: this.creatingPages,
      deferredPages: this.initializers.deferredPages,
      failedPages: this.failedPages,
      maxPages: () => this.maxPages,
      dependencies,
      authority: () => this.authority,
      isSettled: (id) =>
        !this.closed &&
        !this.authorityTransitioning &&
        !this.navigationFence.isFenced &&
        !this.initializers.has(id) &&
        !this.profileSwitches.stagedPages.has(id),
      assertAvailable: this.assertAvailable,
      retireSupersededExecutionHostPages: async (route) => {
        assertExecutionHostRouteNotSuperseded(this.pages.values(), route)
      },
      cleanupPage
    })
    this.releaseMemoryOwner = registerBrowserClientPageMemoryOwner(this.memorySaver)
    this.pageMetadata = new BrowserClientPageMetadataPublisher(
      dependencies.pageMetadata,
      this.pages,
      (id) => !this.closed && !this.authorityTransitioning && !this.initializers.has(id)
    )
  }

  async handle(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    closeInitialization?: BrowserClientInitializationOwner['close']
  ): Promise<BrowserClientHostCommandResult> {
    if (this.closed || this.authorityTransitioning || this.navigationFence.isFenced) {
      return {
        status: 'failed',
        errorCode: 'browser_client_page_executor_closed'
      }
    }
    this.commands?.enter(event.browserPageId)
    try {
      if (closeInitialization) {
        return await closeInitialization(signal)
      }
      const value = await this.memorySaver.executeCommand(event, signal, () =>
        this.executeCommand(event, signal)
      )
      return value === undefined ? { status: 'completed' } : { status: 'completed', value }
    } catch (error) {
      return browserClientPageCommandFailure(error, signal)
    } finally {
      this.commands?.leave(event.browserPageId)
      // Its guest may have settled, or its placement changed, while the command still held the page.
      this.pageMetadata.commandSettled(event.browserPageId)
    }
  }

  private executeCommand(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal
  ): Promise<unknown> {
    return routeBrowserClientPageCommand(
      {
        dependencies: this.dependencies,
        authority: this.authority,
        pages: this.pages,
        failedPages: this.failedPages,
        initializers: this.initializers,
        profileSwitches: this.profileSwitches,
        assertAvailable: this.assertAvailable,
        createPage: (command, commandSignal) => this.createPage(command, commandSignal),
        restorePage: (command, commandSignal) =>
          this.memorySaver.restoreAsFreed(command, commandSignal),
        retirePage: (browserPageId, generation) => this.retirePage(browserPageId, generation),
        cleanupPage: (page, previous, releaseUploads) =>
          this.cleanupPage(page, previous, releaseUploads)
      },
      event,
      signal
    )
  }

  hasPage(browserPageId: string, pageHostGeneration: number): boolean {
    const gen =
      this.pages.get(browserPageId)?.generation ??
      this.memorySaver.freed.get(browserPageId)?.inventory.pageHostGeneration
    return gen === pageHostGeneration
  }

  hostedPageIds(): string[] {
    return this.closed ? [] : [...new Set([...this.pages.keys(), ...this.memorySaver.freed.keys()])]
  }

  hostsPage(browserPageId: string): boolean {
    return (
      !this.closed && (this.pages.has(browserPageId) || this.memorySaver.freed.has(browserPageId))
    )
  }

  pageCookieJar(browserPageId: string) {
    return this.closed ? null : retainedBrowserClientPageCookieJar(this.pages.get(browserPageId))
  }

  hasUnresolvedPage(browserPageId: string, pageHostGeneration: number): boolean {
    return this.failedPages.get(browserPageId)?.pageHostGeneration === pageHostGeneration
  }

  snapshotPageInventory(): readonly BrowserClientHostedPageInventory[] {
    const freed = [...this.memorySaver.freed].map(([id, item]) => [id, item.inventory] as const)
    return snapshotBrowserClientPageInventoryList(
      new Map([...freed, ...this.initializers.deferredPages, ...this.creatingPages]),
      this.pages.values(),
      this.failedPages
    )
  }

  close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise
    }
    this.closed = true
    this.closingPageAttempts = new Map()
    this.initializers.cancelAll()
    this.releaseMemoryOwner()
    this.pageMetadata.dispose()
    return (this.closePromise ??= this.navigationFence
      .fenceBeforeCleanup(
        this.profileSwitches.withStagedPages(this.pages.values()),
        (claim) => this.dependencies.routeWebContents.revokeNavigation(claim),
        async () => {
          await this.memorySaver.close()
          return closeBrowserClientExecutor({
            closeInitializations: () => this.initializers.closeAll(),
            profileSwitches: this.profileSwitches,
            creatingPages: this.creatingPages,
            failedPages: this.failedPages,
            pages: this.pages,
            cleanupPage: (page) => this.cleanupPage(page),
            uploadStaging: this.dependencies.uploadStaging
          })
        }
      )
      .finally(() => {
        this.closingPageAttempts = undefined
      }))
  }

  fenceNavigation(): void {
    this.initializers.cancelAll()
    this.memorySaver.cancelWakes()
    this.navigationFence.fence(this.profileSwitches.withStagedPages(this.pages.values()), (claim) =>
      this.dependencies.routeWebContents.revokeNavigation(claim)
    )
  }

  beginAuthorityTransition(): void {
    if (this.closed || this.authorityTransitioning) {
      throw new Error('browser_client_page_authority_transition_unavailable')
    }
    this.authorityTransitioning = true
    this.initializers.cancelAll()
    this.memorySaver.cancelWakes()
    this.navigationFence.revoke(
      this.profileSwitches.withStagedPages(this.pages.values()),
      (claim) => this.dependencies.routeWebContents.revokeNavigation(claim)
    )
  }

  completeAuthorityTransition(input: BrowserClientPageAuthorityIdentity): void {
    if (this.closed || !this.authorityTransitioning || !input.authorityConnectionIdentity) {
      throw new Error('browser_client_page_authority_transition_unavailable')
    }
    this.initializers.retireCleanupReceipts()
    this.authority = pageAuthorityIdentity(input)
    this.authorityTransitioning = false
    this.memorySaver.resumeWakes()
  }

  whenWakesSettled(): Promise<void> {
    return this.memorySaver.whenWakesSettled()
  }

  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean> {
    return (
      this.initializers.retirePage(browserPageId, pageHostGeneration) ??
      (this.memorySaver.holds(browserPageId)
        ? this.memorySaver
            .retire(browserPageId, pageHostGeneration)
            .then((retired) => retired ?? this.retireLivePage(browserPageId, pageHostGeneration))
        : this.retireLivePage(browserPageId, pageHostGeneration))
    )
  }

  private retireLivePage(browserPageId: string, pageHostGeneration: number): Promise<boolean> {
    return retireBrowserClientRetainedPage(this.pages, browserPageId, pageHostGeneration, (page) =>
      this.cleanupPage(page)
    )
  }

  private createPage(event: BrowserClientHostCommandEvent, signal: AbortSignal): Promise<void> {
    return new BrowserClientExecutorPageCreation({
      dependencies: this.dependencies,
      authority: this.authority,
      pages: this.pages,
      creatingPages: this.creatingPages,
      failedPages: this.failedPages,
      freedPages: this.memorySaver.freed,
      droppingPages: this.memorySaver.dropping,
      initializers: this.initializers,
      maxPages: this.maxPages,
      assertAvailable: this.assertAvailable,
      retirePage: (id, generation) => this.retirePage(id, generation)
    }).createPage(event, signal)
  }

  acquireInitialization(event: BrowserClientHostCommandEvent) {
    return this.initializers.acquire(event)
  }

  cancelInitialization(event: BrowserClientHostCommandEvent): boolean {
    return this.initializers.cancel(event)
  }

  findPageByWebContentsId(webContentsId: number): BrowserClientHostedPageInventory | undefined {
    // A staged profile-switch guest already owns its downloads while it loads the page.
    return findBrowserClientPageByWebContentsId(
      this.profileSwitches.withStagedPages(this.pages.values()),
      webContentsId
    )?.inventory
  }

  private cleanupPage(
    page: BrowserClientRetainedPage,
    previousRendererPage?: Readonly<BrowserClientPageRendererIdentity>,
    releaseUploads = true
  ): Promise<void> {
    const closing = this.closingPageAttempts
    const attempt = closing?.get(page)
    if (attempt) {
      return attempt
    }
    const cleanup = cleanupBrowserClientExecutorPage(
      this.dependencies,
      page,
      previousRendererPage,
      releaseUploads
    )
    closing?.set(page, cleanup)
    return cleanup
  }
}
