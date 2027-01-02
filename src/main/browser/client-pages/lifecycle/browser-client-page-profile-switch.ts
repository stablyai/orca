import type { BrowserClientHostCommandEvent } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientProfileMetadata } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { sameBrowserClientPageAuthority } from '../../client-hosts/commands/browser-client-host-command-authority'
import {
  assertBrowserClientPageCommandNotAborted,
  assertCurrentBrowserClientPageRenderer
} from '../execution/browser-client-page-command-admission'
import {
  BrowserClientPageCommandError,
  isBrowserClientPageCleanupFailure
} from '../execution/browser-client-page-command-failure'
import type { BrowserClientPageCommandExecutorDependencies } from '../execution/browser-client-page-command-executor-dependencies'
import { createReservedBrowserClientPage } from './browser-client-page-creation'
import { pickPageRenderer } from '../renderer/browser-client-page-renderer-contract'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'
import { updateBrowserClientPageInventoryCurrentUrl } from './browser-client-page-inventory'
import { markBrowserClientPageUnavailable } from './browser-client-page-availability'

type ProfileSwitchInput = {
  event: BrowserClientHostCommandEvent
  signal: AbortSignal
  switches: BrowserClientProfileSwitches
  pages: Map<string, BrowserClientRetainedPage>
  dependencies: BrowserClientPageCommandExecutorDependencies
  assertAvailable(): void
  commit(page: BrowserClientRetainedPage): void
  cleanup(page: BrowserClientRetainedPage, releaseUploads: boolean): Promise<void>
}

/** The replacement guest, and what undoing the switch has to take back. */
type StagedReplacement = {
  page?: BrowserClientRetainedPage
  /** Set when the guest failed to mount and could not be cleaned up either. */
  failedCleanup?: () => Promise<void>
  bindingAttempted: boolean
}

export async function switchBrowserClientPageProfile(input: ProfileSwitchInput): Promise<void> {
  const { event, dependencies, switches } = input
  const { old, profile, nextGeneration, bindReplacement } = admitProfileSwitch(input)
  const create: BrowserClientHostCommandEvent = {
    ...event,
    pageHostGeneration: nextGeneration,
    command: {
      type: 'createPage',
      browserProfileId: profile.id,
      profile,
      executionHostKey: old.inventory.executionHostKey,
      ...(old.inventory.workspaceId ? { workspaceId: old.inventory.workspaceId } : {})
    }
  }
  const staged: StagedReplacement = { bindingAttempted: false }
  old.reconciling = true
  switches.stagedPages.set(event.browserPageId, null)
  try {
    await stageReplacementGuest(input, old, staged, create)
    const page = staged.page
    if (!page || page.registration.partition === old.registration.partition) {
      throw new BrowserClientPageCommandError('browser_client_page_profile_partition_conflict')
    }
    assertSwitchStillWanted(input, old)
    await dependencies.retireAutomation({
      keepGuestBinding: true,
      browserPageId: event.browserPageId,
      pageHostGeneration: old.generation,
      registration: old.registration
    })
    // Fencing during automation retirement must stop the staged guest before navigation.
    assertSwitchStillWanted(input, page)
    staged.bindingAttempted = true
    bindReplacement({
      registration: page.registration,
      browserProfileId: profile.id
    })
    const url = old.inventory.currentUrl
    if (url && url !== 'about:blank') {
      if (!(await dependencies.routeWebContents.navigateGuest(page.lifecycleClaim, url))) {
        throw new BrowserClientPageCommandError('browser_client_page_navigation_failed')
      }
      page.inventory = updateBrowserClientPageInventoryCurrentUrl(page.inventory, url)
    }
    assertSwitchStillWanted(input, page)
    if (
      input.pages.get(event.browserPageId) !== old ||
      !old.lifecycleClaim.isCurrent() ||
      !page.lifecycleClaim.isCurrent()
    ) {
      throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
    }
    input.commit(page)
  } catch (error) {
    const oldAlive = old.lifecycleClaim.isCurrent()
    try {
      if (staged.bindingAttempted && oldAlive) {
        // Rebind first: releasing the staged binding would otherwise cancel the page's downloads.
        dependencies.guestBinding.bind({
          registration: old.registration,
          browserProfileId: old.inventory.browserProfileId
        })
      }
      const cleanup = retainStagedCleanup(input, staged, error)
      if (cleanup) {
        await cleanup()
        switches.retainedCleanups.delete(cleanup)
      }
    } finally {
      returnPageToOldGuest(input, old)
    }
    throw error
  }
  switches.stagedPages.delete(event.browserPageId)
  old.reconciling = false
  await switches.retire(old, (page) => input.cleanup(page, true))
}

/** Refuses a switch of a page that is gone, busy or newer, and one that would change nothing. */
function admitProfileSwitch({ event, pages, dependencies }: ProfileSwitchInput) {
  if (event.command.type !== 'switchProfile') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  const old = pages.get(event.browserPageId)
  if (
    !old ||
    old.retiring ||
    old.reconciling ||
    !sameBrowserClientPageAuthority(old.inventory, event) ||
    event.command.nextPageHostGeneration <= old.generation
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
  }
  const profile = BrowserClientProfileMetadata.parse(event.command.profile)
  const bindReplacement = dependencies.guestBinding.bindReplacement
  if (!bindReplacement) {
    throw new BrowserClientPageCommandError('browser_client_page_profile_switch_unsupported')
  }
  if (profile.id === old.inventory.browserProfileId) {
    throw new BrowserClientPageCommandError('browser_client_page_profile_switch_redundant')
  }
  const nextGeneration = event.command.nextPageHostGeneration
  return { old, profile, nextGeneration, bindReplacement }
}

function assertSwitchStillWanted(input: ProfileSwitchInput, page: BrowserClientRetainedPage): void {
  assertBrowserClientPageCommandNotAborted(input.signal)
  input.assertAvailable()
  assertCurrentBrowserClientPageRenderer(page.renderer)
}

/** Mounts the replacement beside the old guest, which keeps the page until the switch commits. */
function stageReplacementGuest(
  input: ProfileSwitchInput,
  old: BrowserClientRetainedPage,
  staged: StagedReplacement,
  create: BrowserClientHostCommandEvent
): Promise<BrowserClientRetainedPage> {
  const { dependencies } = input
  return createReservedBrowserClientPage(
    {
      ...dependencies,
      // Keep the replacement guest in the window currently displaying this page when it is still live.
      selectRenderer: () =>
        old.renderer.isCurrent()
          ? old.renderer
          : pickPageRenderer(dependencies.selectRenderer, old.renderer.rendererWebContentsId),
      retainFailedCleanup: (cleanup) => {
        staged.failedCleanup = cleanup
      },
      // A profile switch cannot change the execution route or supersede the old guest.
      retireSupersededExecutionHostPages: async () => {},
      guestBinding: { bind: () => {}, release: () => {} }
    },
    create,
    input.signal,
    input.assertAvailable,
    (page) => {
      staged.page = page
      input.switches.stagedPages.set(create.browserPageId, page)
    }
  )
}

/** Keeps what the switch must still release for close(), and returns it if it can be tried now. */
function retainStagedCleanup(
  input: ProfileSwitchInput,
  { page, failedCleanup }: StagedReplacement,
  error: unknown
): (() => Promise<void>) | undefined {
  const { switches } = input
  if (page) {
    const cleanup = () => input.cleanup(page, false)
    switches.retainedCleanups.add(cleanup)
    return cleanup
  }
  if (failedCleanup) {
    switches.retainedCleanups.add(failedCleanup)
  } else if (isBrowserClientPageCleanupFailure(error)) {
    // Retain staging failures so close() reports unreleased resources.
    const unresolved = async () => {
      throw error
    }
    switches.retainedCleanups.add(unresolved)
  }
  return undefined
}

function returnPageToOldGuest(input: ProfileSwitchInput, old: BrowserClientRetainedPage): void {
  input.switches.stagedPages.delete(input.event.browserPageId)
  old.reconciling = false
  if (!old.lifecycleClaim.isCurrent()) {
    // Reconciliation suppressed the original loss notification; report it now.
    markBrowserClientPageUnavailable(input.pages, old.registration, (id, generation) =>
      input.dependencies.onPageUnavailable?.(id, generation)
    )
  }
}

export class BrowserClientProfileSwitches {
  readonly retainedCleanups = new Set<() => Promise<void>>()
  /** Null reserves a switch before its staged guest mounts. */
  readonly stagedPages = new Map<string, BrowserClientRetainedPage | null>()

  // Staged guests already hold navigation grants and own downloads.
  withStagedPages(pages: Iterable<BrowserClientRetainedPage>): BrowserClientRetainedPage[] {
    return [...pages, ...[...this.stagedPages.values()].filter((page) => page !== null)]
  }

  async retire(
    page: BrowserClientRetainedPage,
    cleanupPage: (page: BrowserClientRetainedPage) => Promise<void>
  ): Promise<void> {
    const cleanup = () => cleanupPage(page)
    this.retainedCleanups.add(cleanup)
    try {
      await cleanup()
      this.retainedCleanups.delete(cleanup)
    } catch (error) {
      console.warn('[browser-client-page] Replaced guest cleanup remains unresolved', error)
    }
  }
}
