import {
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH,
  type BrowserClientHostedPageInventory,
  type BrowserClientHostCommandEvent
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientProfileMetadata } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../shared/browser/navigation/browser-url'
import { sameBrowserClientPageAuthority } from '../../client-hosts/commands/browser-client-host-command-authority'
import { assertBrowserClientPageCommandNotAborted } from '../execution/browser-client-page-command-admission'
import { BrowserClientPageCommandError } from '../execution/browser-client-page-command-failure'
import type { History } from '../../guest-lifecycle/browser-page-memory-state'
import { updateBrowserClientPageInventoryCurrentUrl } from './browser-client-page-inventory'
import {
  createReconciliationInventory,
  reconciliationCreateEvent
} from './browser-client-page-reconciliation'

export type FreedPage = {
  /** Still reported to the server as active, so it keeps the page's row and placement. */
  inventory: BrowserClientHostedPageInventory
  createEvent: BrowserClientHostCommandEvent
  /** Redacted URL retained only when longer than the inventory URL cap. */
  restoreUrl?: string
  /** Back/forward list with scroll and form contents; kept in this process only, never reported. */
  history?: History
  /** Highest metadata revision published for this page generation so a relocated window continues monotonically. */
  metadataRevision?: number
  /** Window that last hosted this page so server-triggered wakes stay in that window while it is open. */
  rendererWebContentsId?: number
  retiring: Promise<void>
}

export function validateFreedNavigationUrl(rawUrl: string): string {
  const normalized = normalizeBrowserNavigationUrl(rawUrl)
  if (!normalized || normalized.startsWith('file:')) {
    throw new BrowserClientPageCommandError('browser_client_page_navigation_invalid')
  }
  return redactKagiSessionToken(normalized)
}

export function createFreedPageFromRestore(event: BrowserClientHostCommandEvent): FreedPage {
  if (event.command.type !== 'restorePage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  if (event.command.profile) {
    BrowserClientProfileMetadata.parse(event.command.profile)
  }
  const safeUrl =
    event.command.url === undefined ? undefined : validateFreedNavigationUrl(event.command.url)
  return {
    inventory: createReconciliationInventory(event, 'active', safeUrl),
    createEvent: reconciliationCreateEvent(event),
    ...(safeUrl !== undefined && safeUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH
      ? { restoreUrl: safeUrl }
      : {}),
    retiring: Promise.resolve()
  }
}

export function createFreedPageFromDeferred(
  createEvent: BrowserClientHostCommandEvent,
  inventory: BrowserClientHostedPageInventory,
  safeUrl: string
): FreedPage {
  return {
    inventory: Object.freeze({
      ...updateBrowserClientPageInventoryCurrentUrl(inventory, safeUrl),
      state: 'active' as const
    }),
    createEvent,
    ...(safeUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH
      ? { restoreUrl: safeUrl }
      : {}),
    retiring: Promise.resolve()
  }
}

export function validateFreedReclaim(freed: FreedPage, event: BrowserClientHostCommandEvent): void {
  if (event.command.type !== 'reclaimPage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  const { command } = event
  if (
    freed.inventory.authorityRuntimeId !== event.authorityRuntimeId ||
    !sameBrowserClientPageAuthority(freed.inventory, command.previousAuthority) ||
    freed.inventory.browserProfileId !== command.browserProfileId ||
    freed.inventory.executionHostKey !== command.executionHostKey
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_reconciliation_authority_stale')
  }
}

export function applyFreedReclaim(
  freed: FreedPage,
  event: BrowserClientHostCommandEvent
): FreedPage {
  // Without a guest a reconnect only renames the page; replace the record so any concurrent wake fences.
  return {
    ...freed,
    metadataRevision: undefined,
    inventory: createReconciliationInventory(event, 'active', freed.inventory.currentUrl)
  }
}

export function validateFreedProfileSwitch(
  freed: FreedPage,
  event: BrowserClientHostCommandEvent,
  hasBindReplacement: boolean
) {
  if (event.command.type !== 'switchProfile') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  if (
    !sameBrowserClientPageAuthority(freed.inventory, event) ||
    event.command.nextPageHostGeneration <= freed.inventory.pageHostGeneration
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
  }
  const profile = BrowserClientProfileMetadata.parse(event.command.profile)
  if (!hasBindReplacement) {
    throw new BrowserClientPageCommandError('browser_client_page_profile_switch_unsupported')
  }
  if (profile.id === freed.inventory.browserProfileId) {
    throw new BrowserClientPageCommandError('browser_client_page_profile_switch_redundant')
  }
  if (freed.createEvent.command.type !== 'createPage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  return profile
}

export function applyFreedProfileSwitch(
  freed: FreedPage,
  event: BrowserClientHostCommandEvent,
  profile: ReturnType<typeof BrowserClientProfileMetadata.parse>
): FreedPage {
  if (event.command.type !== 'switchProfile' || freed.createEvent.command.type !== 'createPage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  return {
    ...freed,
    history: undefined,
    metadataRevision: undefined,
    createEvent: {
      ...freed.createEvent,
      pageHostGeneration: event.command.nextPageHostGeneration,
      command: {
        ...freed.createEvent.command,
        browserProfileId: profile.id,
        profile
      }
    },
    inventory: Object.freeze({
      ...freed.inventory,
      pageHostGeneration: event.command.nextPageHostGeneration,
      browserProfileId: profile.id
    })
  }
}

export function canSkipFreedReopen(event: BrowserClientHostCommandEvent): boolean {
  return (
    event.command.type === 'automation' &&
    event.command.method === 'browser.goto' &&
    typeof event.command.params.url === 'string' &&
    event.command.params.expectUrl === undefined
  )
}

export function canTakeReopenOwnership(
  inventory: BrowserClientHostedPageInventory | undefined,
  event: BrowserClientHostCommandEvent
): boolean {
  if (
    !inventory ||
    inventory.pageHostGeneration !== event.pageHostGeneration ||
    !sameBrowserClientPageAuthority(inventory, event)
  ) {
    return false
  }
  const url =
    event.command.type === 'navigate'
      ? event.command.url
      : event.command.type === 'automation' &&
          canSkipFreedReopen(event) &&
          typeof event.command.params.url === 'string'
        ? event.command.params.url
        : null
  if (url === null) {
    return false
  }
  const normalized = normalizeBrowserNavigationUrl(url)
  return Boolean(normalized && !normalized.startsWith('file:'))
}

export function assertFreedCommandAuthority(
  freed: FreedPage,
  event: BrowserClientHostCommandEvent
): void {
  if (
    freed.inventory.pageHostGeneration !== event.pageHostGeneration ||
    !sameBrowserClientPageAuthority(freed.inventory, event)
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_generation_stale')
  }
}

export function assertFreedCloseAuthority(
  freed: FreedPage,
  event: BrowserClientHostCommandEvent
): void {
  if (
    event.command.type !== 'closePage' ||
    event.pageHostGeneration !== event.command.targetAuthority.pageHostGeneration ||
    !sameBrowserClientPageAuthority(freed.inventory, event.command.targetAuthority)
  ) {
    throw new BrowserClientPageCommandError('browser_client_page_reconciliation_authority_stale')
  }
}

export function awaitWithSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  assertBrowserClientPageCommandNotAborted(signal)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new BrowserClientPageCommandError('browser_client_page_command_aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export const requeueFreedPage = (
  freed: FreedPage,
  page: { metadataRevision?: number; renderer: { rendererWebContentsId: number } },
  retiring: Promise<void>
): FreedPage => ({
  ...freed,
  metadataRevision: Math.max(freed.metadataRevision ?? 0, page.metadataRevision ?? 0) || undefined,
  rendererWebContentsId: page.renderer.rendererWebContentsId,
  retiring
})

export function trackRetiringFreedPage(
  browserPageId: string,
  freed: FreedPage,
  freedPages: Map<string, FreedPage>,
  failedPages: Map<string, BrowserClientHostedPageInventory>
): void {
  freedPages.set(browserPageId, freed)
  freed.retiring.catch(() => {
    if (freedPages.get(browserPageId) === freed) {
      freedPages.delete(browserPageId)
      failedPages.set(browserPageId, Object.freeze({ ...freed.inventory, state: 'outcomeUnknown' }))
    }
  })
}

export async function dropFreedPage(
  browserPageId: string,
  freedPages: Map<string, FreedPage>,
  droppingPages: Map<string, FreedPage>,
  failedPages: Map<string, BrowserClientHostedPageInventory>
): Promise<void> {
  const freed = freedPages.get(browserPageId)
  if (!freed) {
    return
  }
  freedPages.delete(browserPageId)
  droppingPages.set(browserPageId, freed)
  try {
    await freed.retiring
  } catch (error) {
    failedPages.set(browserPageId, Object.freeze({ ...freed.inventory, state: 'outcomeUnknown' }))
    throw error
  } finally {
    if (droppingPages.get(browserPageId) === freed) {
      droppingPages.delete(browserPageId)
    }
  }
}

export async function waitWakingMap(
  waking: ReadonlyMap<string, { promise: Promise<void> }>,
  browserPageId: string,
  signal?: AbortSignal
): Promise<void> {
  while (waking.has(browserPageId)) {
    const work = waking.get(browserPageId)!.promise
    await (signal ? awaitWithSignal(work, signal) : work).catch((error) => {
      if (signal?.aborted) {
        throw error
      }
    })
  }
}

export async function settleAllWakes(
  waking: ReadonlyMap<string, { promise: Promise<void> }>
): Promise<void> {
  while (waking.size > 0) {
    await Promise.allSettled([...waking.values()].map((entry) => entry.promise))
  }
}
