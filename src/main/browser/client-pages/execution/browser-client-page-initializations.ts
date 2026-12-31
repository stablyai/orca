import type { BrowserClientInitializationOwner } from '../../client-hosts/commands/browser-client-host-command-state'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '#shared/browser/navigation/browser-url'
import type {
  BrowserClientHostedPageInventory,
  BrowserClientHostCommandEvent
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import { sameBrowserClientPageAuthority } from '../../client-hosts/commands/browser-client-host-command-authority'
import type {
  BrowserClientRetainedPage,
  BrowserClientPageLifecycleRegistry
} from '../lifecycle/browser-client-page-retained-state'
import { updateBrowserClientPageInventoryCurrentUrl } from '../lifecycle/browser-client-page-inventory'
import {
  createFreedPageFromDeferred,
  validateFreedNavigationUrl,
  type FreedPage
} from '../lifecycle/browser-client-page-freed-record'
import { assertBrowserClientPageCommandNotAborted } from './browser-client-page-command-admission'
import { BrowserClientPageCommandError } from './browser-client-page-command-failure'

export type PageInitialization = {
  identity: Pick<
    BrowserClientHostCommandEvent,
    | 'authorityRuntimeId'
    | 'authorityEpoch'
    | 'browserHostClientId'
    | 'browserHostGeneration'
    | 'pageHostGeneration'
    | 'browserPageId'
  >
  event?: BrowserClientHostCommandEvent
  controller?: AbortController
  creation?: Promise<void>
  page?: BrowserClientRetainedPage
  deferredCreateEvent?: BrowserClientHostCommandEvent
  deferredInventory?: BrowserClientHostedPageInventory
  failedCleanup?: () => Promise<void>
  cleaned?: boolean
}

export class BrowserClientPageInitializations {
  private readonly operations = new Map<string, PageInitialization>()
  readonly deferredPages = new Map<string, BrowserClientHostedPageInventory>()

  constructor(
    private readonly pages: Map<string, BrowserClientRetainedPage>,
    private readonly failedPages: Map<string, BrowserClientHostedPageInventory>,
    private readonly routeWebContents: BrowserClientPageLifecycleRegistry,
    private readonly cleanupPage: (page: BrowserClientRetainedPage) => Promise<void>,
    private readonly deferredHooks?: {
      assertAvailable(): void
      admitDeferredPage(browserPageId: string, entry: FreedPage): void
      settleDeferredPage?(browserPageId: string): void
    }
  ) {}

  has(browserPageId: string): boolean {
    const initializer = this.operations.get(browserPageId)
    return initializer !== undefined && !initializer.cleaned
  }

  begin(event: BrowserClientHostCommandEvent): PageInitialization | undefined {
    if (event.command.type !== 'createPage' || event.command.initialUrl === undefined) {
      return undefined
    }
    const existing = this.operations.get(event.browserPageId)
    if (
      existing &&
      sameBrowserClientPageAuthority(existing.identity, event) &&
      existing.identity.pageHostGeneration === event.pageHostGeneration
    ) {
      return existing
    }
    const {
      authorityRuntimeId,
      authorityEpoch,
      browserHostClientId,
      browserHostGeneration,
      pageHostGeneration,
      browserPageId
    } = event
    const initializer = {
      identity: {
        authorityRuntimeId,
        authorityEpoch,
        browserHostClientId,
        browserHostGeneration,
        pageHostGeneration,
        browserPageId
      },
      event,
      controller: new AbortController()
    }
    this.operations.set(event.browserPageId, initializer)
    return initializer
  }

  ownsClose(event: BrowserClientHostCommandEvent): boolean {
    const initializer = this.operations.get(event.browserPageId)
    return Boolean(
      event.command.type === 'closePage' &&
      initializer &&
      sameBrowserClientPageAuthority(initializer.identity, event.command.targetAuthority) &&
      event.pageHostGeneration === initializer.identity.pageHostGeneration
    )
  }

  async creationFailed(initializer: PageInitialization): Promise<void> {
    await this.cleanupInitializer(initializer)
  }

  retireCleanupReceipts(): void {
    for (const [id, initializer] of this.operations) {
      if (initializer.cleaned) {
        this.operations.delete(id)
      }
    }
  }

  acquire(event: BrowserClientHostCommandEvent): BrowserClientInitializationOwner | undefined {
    const initializer = this.begin(event)
    if (!initializer) {
      return undefined
    }
    const browserPageId = initializer.identity.browserPageId
    return {
      isRetired: () => initializer.cleaned === true,
      cancel: (close) => this.operations.get(browserPageId) === initializer && this.cancel(close),
      close: async (signal) => {
        assertBrowserClientPageCommandNotAborted(signal)
        await this.cleanupInitializer(initializer)
        if (this.operations.get(browserPageId) === initializer) {
          this.operations.delete(browserPageId)
        }
        return { status: 'completed' }
      },
      release: () => {
        // A failed cleanup stays owned: inventory still lists the page, and only its exact close can retry it.
        if (this.operations.get(browserPageId) === initializer && !initializer.failedCleanup) {
          if (
            initializer.deferredInventory &&
            this.deferredPages.get(browserPageId) === initializer.deferredInventory
          ) {
            this.deferredPages.delete(browserPageId)
            this.deferredHooks?.settleDeferredPage?.(browserPageId)
          }
          this.operations.delete(browserPageId)
        }
      }
    }
  }

  retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean> | undefined {
    const initializer = this.operations.get(browserPageId)
    if (initializer?.identity.pageHostGeneration !== pageHostGeneration) {
      return undefined
    }
    initializer.controller?.abort()
    return this.cleanupInitializer(initializer).then(() => true)
  }

  cancel(event: BrowserClientHostCommandEvent): boolean {
    const initializer = this.operations.get(event.browserPageId)
    if (
      event.command.type !== 'closePage' ||
      !initializer ||
      !sameBrowserClientPageAuthority(initializer.identity, event.command.targetAuthority) ||
      event.pageHostGeneration !== initializer.identity.pageHostGeneration
    ) {
      return false
    }
    initializer.controller?.abort()
    return true
  }

  cancelAll(): void {
    for (const initializer of this.operations.values()) {
      initializer.controller?.abort()
    }
  }

  async initialize(event: BrowserClientHostCommandEvent, signal: AbortSignal): Promise<string> {
    const initializer = this.operations.get(event.browserPageId)
    const controller = initializer?.controller
    const bootstrap = initializer?.event
    if (
      event.command.type !== 'navigate' ||
      bootstrap?.command.type !== 'createPage' ||
      !initializer ||
      !controller ||
      !sameBrowserClientPageAuthority(initializer.identity, event) ||
      event.commandSequence !== bootstrap.commandSequence + 1 ||
      normalizeBrowserNavigationUrl(event.command.url) !==
        normalizeBrowserNavigationUrl(bootstrap.command.initialUrl ?? '')
    ) {
      throw new BrowserClientPageCommandError('browser_client_page_initialization_stale')
    }
    const combined = AbortSignal.any([signal, controller.signal])
    if (initializer.deferredCreateEvent && initializer.deferredInventory) {
      try {
        assertBrowserClientPageCommandNotAborted(combined)
        this.deferredHooks?.assertAvailable()
        const safeUrl = validateFreedNavigationUrl(event.command.url)
        if (this.operations.get(event.browserPageId) !== initializer) {
          throw new BrowserClientPageCommandError('browser_client_page_initialization_stale')
        }
        const entry = createFreedPageFromDeferred(
          initializer.deferredCreateEvent,
          initializer.deferredInventory,
          safeUrl
        )
        this.deferredHooks?.admitDeferredPage(event.browserPageId, entry)
        this.deferredPages.delete(event.browserPageId)
        this.operations.delete(event.browserPageId)
        return safeUrl
      } catch (error) {
        initializer.controller?.abort()
        await this.cleanupInitializer(initializer)
        throw error
      }
    }
    const page = this.pages.get(event.browserPageId)
    if (!page || initializer.page !== page || !this.routeWebContents.initializeGuest) {
      throw new BrowserClientPageCommandError('browser_client_page_initialization_stale')
    }
    try {
      const url = await this.routeWebContents.initializeGuest(
        page.lifecycleClaim,
        event.command.url,
        combined
      )
      assertBrowserClientPageCommandNotAborted(combined)
      if (
        this.operations.get(event.browserPageId) !== initializer ||
        this.pages.get(event.browserPageId) !== page ||
        !page.lifecycleClaim.isCurrent()
      ) {
        throw new BrowserClientPageCommandError('browser_client_page_initialization_stale')
      }
      page.inventory = Object.freeze({
        ...updateBrowserClientPageInventoryCurrentUrl(page.inventory, url),
        state: 'active'
      })
      this.operations.delete(event.browserPageId)
      return redactKagiSessionToken(url)
    } catch (error) {
      initializer.controller?.abort()
      await this.cleanupInitializer(initializer)
      throw error
    }
  }

  private async cleanupInitializer(initializer: PageInitialization): Promise<void> {
    await initializer.creation?.catch(() => undefined)
    if (initializer.failedCleanup) {
      await initializer.failedCleanup()
      initializer.failedCleanup = undefined
    }
    if (
      initializer.deferredInventory &&
      this.deferredPages.get(initializer.identity.browserPageId) === initializer.deferredInventory
    ) {
      this.deferredPages.delete(initializer.identity.browserPageId)
      this.deferredHooks?.settleDeferredPage?.(initializer.identity.browserPageId)
    }
    const page = initializer.page
    if (page) {
      page.retiring = this.cleanupPage(page)
      await page.retiring
      if (this.pages.get(initializer.identity.browserPageId) === page) {
        this.pages.delete(initializer.identity.browserPageId)
      }
    }
    const failed = this.failedPages.get(initializer.identity.browserPageId)
    if (failed && sameBrowserClientPageAuthority(failed, initializer.identity)) {
      this.failedPages.delete(initializer.identity.browserPageId)
    }
    initializer.cleaned = true
    initializer.event = undefined
    initializer.controller = undefined
    initializer.creation = undefined
    initializer.page = undefined
    initializer.deferredCreateEvent = undefined
    initializer.deferredInventory = undefined
  }

  async close(event: BrowserClientHostCommandEvent, signal: AbortSignal): Promise<void> {
    const initializer = this.operations.get(event.browserPageId)
    assertBrowserClientPageCommandNotAborted(signal)
    if (!initializer || !this.cancel(event)) {
      throw new BrowserClientPageCommandError('browser_client_page_reconciliation_authority_stale')
    }
    await this.cleanupInitializer(initializer)
    if (this.operations.get(event.browserPageId) === initializer) {
      this.operations.delete(event.browserPageId)
    }
  }

  async closeAll(): Promise<void> {
    const failures: unknown[] = []
    for (const [id, initializer] of this.operations) {
      try {
        await this.cleanupInitializer(initializer)
        if (this.operations.get(id) === initializer) {
          this.operations.delete(id)
        }
      } catch (error) {
        failures.push(error)
      }
    }
    this.deferredPages.clear()
    if (failures.length) {
      throw new AggregateError(failures, 'Browser client initializers cleanup failed')
    }
  }
}
