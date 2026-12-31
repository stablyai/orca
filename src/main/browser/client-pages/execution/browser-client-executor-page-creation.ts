import type {
  BrowserClientHostCommandEvent,
  BrowserClientHostedPageInventory
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import type { BrowserClientRetainedPage } from '../lifecycle/browser-client-page-retained-state'
import { assertBrowserClientPageCommandNotAborted } from './browser-client-page-command-admission'
import type {
  BrowserClientPageAuthorityIdentity,
  BrowserClientPageCommandExecutorDependencies
} from './browser-client-page-command-executor-dependencies'
import {
  BrowserClientPageCommandError,
  isBrowserClientPageCleanupFailure
} from './browser-client-page-command-failure'
import type {
  BrowserClientPageInitializations,
  PageInitialization
} from './browser-client-page-initializations'
import { assertBrowserClientPageAdmission } from '../lifecycle/browser-client-page-admission'
import { validateFreedNavigationUrl } from '../lifecycle/browser-client-page-freed-record'
import { createBrowserClientPageInventory } from '../lifecycle/browser-client-page-inventory'
import { createReservedBrowserClientPage } from '../lifecycle/browser-client-page-creation'
import { retireSupersededExecutionHostPages } from '../lifecycle/browser-client-page-execution-host-supersession'
import { publishBrowserClientRetainedPage } from '../lifecycle/browser-client-page-availability'

type PageCreationParts = {
  dependencies: BrowserClientPageCommandExecutorDependencies
  authority: BrowserClientPageAuthorityIdentity
  pages: Map<string, BrowserClientRetainedPage>
  creatingPages: Map<string, BrowserClientHostedPageInventory>
  failedPages: Map<string, BrowserClientHostedPageInventory>
  // Freed and dropping pages still count against admission until retirement settles.
  freedPages: ReadonlyMap<string, unknown>
  droppingPages: ReadonlyMap<string, unknown>
  initializers: BrowserClientPageInitializations
  maxPages: number
  assertAvailable: () => void
  retirePage: (id: string, generation: number) => Promise<boolean>
}

export class BrowserClientExecutorPageCreation {
  constructor(private readonly parts: PageCreationParts) {}

  async createPage(event: BrowserClientHostCommandEvent, signal: AbortSignal): Promise<void> {
    if (event.command.type !== 'createPage') {
      throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
    }
    assertBrowserClientPageAdmission(
      [
        this.parts.pages,
        this.parts.creatingPages,
        this.parts.failedPages,
        this.parts.freedPages,
        this.parts.droppingPages,
        this.parts.initializers.deferredPages
      ],
      this.parts.maxPages,
      event.browserPageId
    )
    if (event.command.deferred === true && event.command.initialUrl !== undefined) {
      const initializer = this.parts.initializers.begin(event)
      try {
        const initializationSignal = initializer?.controller?.signal
        const combined = initializationSignal
          ? AbortSignal.any([signal, initializationSignal])
          : signal
        assertBrowserClientPageCommandNotAborted(combined)
        this.parts.assertAvailable()
        validateFreedNavigationUrl(event.command.initialUrl)
        if (event.command.profile) {
          BrowserClientProfileMetadata.parse(event.command.profile)
        }
        const { initialUrl: _initialUrl, deferred: _deferred, ...createCommand } = event.command
        const deferredInventory = createBrowserClientPageInventory(event, 'outcomeUnknown')
        if (initializer) {
          initializer.deferredCreateEvent = { ...event, command: createCommand }
          initializer.deferredInventory = deferredInventory
          this.parts.initializers.deferredPages.set(event.browserPageId, deferredInventory)
        }
        return
      } catch (error) {
        if (initializer) {
          await this.parts.initializers.creationFailed(initializer)
        }
        throw error
      }
    }
    const unknownInventory = createBrowserClientPageInventory(event, 'outcomeUnknown')
    this.parts.creatingPages.set(event.browserPageId, unknownInventory)
    const initializer = this.parts.initializers.begin(event)
    try {
      const initializationSignal = initializer?.controller?.signal
      const creation = this.createReservedPage(
        event,
        initializationSignal ? AbortSignal.any([signal, initializationSignal]) : signal,
        initializer
      )
      if (initializer) {
        initializer.creation = creation
      }
      await creation
    } catch (error) {
      if (initializer && !isBrowserClientPageCleanupFailure(error)) {
        await this.parts.initializers.creationFailed(initializer)
      }
      if (isBrowserClientPageCleanupFailure(error)) {
        this.parts.failedPages.set(event.browserPageId, unknownInventory)
      }
      throw error
    } finally {
      this.parts.creatingPages.delete(event.browserPageId)
    }
  }

  private async createReservedPage(
    event: BrowserClientHostCommandEvent,
    signal: AbortSignal,
    initializer?: PageInitialization
  ): Promise<void> {
    await createReservedBrowserClientPage(
      {
        ...this.parts.dependencies,
        ...this.parts.authority,
        ...(initializer
          ? {
              retainFailedCleanup: (cleanup: () => Promise<void>) => {
                initializer.failedCleanup = cleanup
              }
            }
          : {}),
        retireSupersededExecutionHostPages: (route) =>
          retireSupersededExecutionHostPages(this.parts.pages.values(), route, (id, generation) =>
            this.parts.retirePage(id, generation)
          )
      },
      event,
      signal,
      this.parts.assertAvailable,
      (page) => {
        if (initializer) {
          initializer.page = page
        }
        publishBrowserClientRetainedPage(
          this.parts.dependencies,
          this.parts.pages,
          page,
          initializer ? () => initializer.controller?.abort() : undefined
        )
      }
    )
  }
}
