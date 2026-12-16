import {
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_BYTES,
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES,
  BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH,
  BrowserClientHostedPageInventoryList,
  browserClientHostedPageInventoryByteLength,
  type BrowserClientHostedPageInventory,
  type BrowserClientHostCommandEvent
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import {
  BrowserClientPageMetadataParams,
  isChromeExtensionSchemeUrl
} from '../../../../shared/browser/client-hosting/browser-client-page-metadata-protocol'
import type { BrowserClientPageRenderer } from '../renderer/browser-client-page-renderer-contract'
import { BrowserClientPageCommandError } from '../execution/browser-client-page-command-failure'
import type { BrowserRouteGuestLifecycleClaim } from '../../routing/guest-authority/browser-route-page-authority'
import { redactKagiSessionToken } from '../../../../shared/browser/navigation/browser-url'

export function createBrowserClientPageInventory(
  event: BrowserClientHostCommandEvent,
  state: BrowserClientHostedPageInventory['state']
): BrowserClientHostedPageInventory {
  if (event.command.type !== 'createPage') {
    throw new BrowserClientPageCommandError('browser_client_page_command_invalid')
  }
  // Redaction re-serializes the URL and can lengthen it, so the limit applies to what is stored.
  const initialUrl =
    event.command.initialUrl === undefined
      ? undefined
      : isChromeExtensionSchemeUrl(event.command.initialUrl)
        ? 'about:blank'
        : redactKagiSessionToken(event.command.initialUrl)
  return Object.freeze({
    authorityRuntimeId: event.authorityRuntimeId,
    authorityEpoch: event.authorityEpoch,
    browserHostClientId: event.browserHostClientId,
    browserHostGeneration: event.browserHostGeneration,
    browserPageId: event.browserPageId,
    pageHostGeneration: event.pageHostGeneration,
    browserProfileId: event.command.browserProfileId,
    executionHostKey: event.command.executionHostKey,
    state,
    ...(initialUrl === undefined ||
    initialUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH
      ? {}
      : { currentUrl: initialUrl }),
    ...(event.command.workspaceId ? { workspaceId: event.command.workspaceId } : {})
  })
}

export function snapshotBrowserClientPageInventory(
  inventory: BrowserClientHostedPageInventory,
  renderer: BrowserClientPageRenderer,
  lifecycleClaim: BrowserRouteGuestLifecycleClaim,
  forceOutcomeUnknown = false
): BrowserClientHostedPageInventory {
  return Object.freeze({
    ...inventory,
    state:
      !forceOutcomeUnknown &&
      inventory.state === 'active' &&
      browserClientPageRendererIsCurrent(renderer) &&
      browserRouteGuestLifecycleClaimIsCurrent(lifecycleClaim)
        ? 'active'
        : 'outcomeUnknown'
  })
}

export function snapshotBrowserClientPageInventoryList(
  creatingPages: ReadonlyMap<string, BrowserClientHostedPageInventory>,
  retainedPages: Iterable<{
    inventory: BrowserClientHostedPageInventory
    lifecycleClaim: BrowserRouteGuestLifecycleClaim
    renderer: BrowserClientPageRenderer
    retiring: Promise<void> | null
    reconciling: boolean
  }>,
  failedPages: ReadonlyMap<string, BrowserClientHostedPageInventory>
): readonly BrowserClientHostedPageInventory[] {
  const inventoryByPageId = new Map(creatingPages)
  for (const page of retainedPages) {
    inventoryByPageId.set(
      page.inventory.browserPageId,
      snapshotBrowserClientPageInventory(
        page.inventory,
        page.renderer,
        page.lifecycleClaim,
        page.retiring !== null || page.reconciling
      )
    )
  }
  for (const page of failedPages.values()) {
    inventoryByPageId.set(page.browserPageId, page)
  }
  return Object.freeze(
    [...inventoryByPageId.values()].sort((left, right) =>
      left.browserPageId < right.browserPageId
        ? -1
        : left.browserPageId > right.browserPageId
          ? 1
          : 0
    )
  )
}

export function prepareBrowserClientPageInventoryForAttach(
  pages: readonly BrowserClientHostedPageInventory[]
): readonly BrowserClientHostedPageInventory[] | undefined {
  if (pages.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_PAGES) {
    return undefined
  }
  const inventory: BrowserClientHostedPageInventory[] = []
  for (const page of pages) {
    const parsed = BrowserClientHostedPageInventoryList.element.safeParse(page)
    if (!parsed.success) {
      return undefined
    }
    inventory.push(
      parsed.data.currentUrl === undefined
        ? parsed.data
        : updateBrowserClientPageInventoryCurrentUrl(parsed.data, parsed.data.currentUrl)
    )
  }
  let inventoryBytes = browserClientHostedPageInventoryByteLength(inventory)
  if (inventoryBytes <= BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_BYTES) {
    const prepared = BrowserClientHostedPageInventoryList.safeParse(inventory)
    return prepared.success ? prepared.data : undefined
  }
  const optionalUrls = inventory
    .flatMap((page, index) => {
      if (page.currentUrl === undefined) {
        return []
      }
      const withoutUrl = omitBrowserClientPageInventoryUrl(page)
      return [
        {
          browserPageId: page.browserPageId,
          index,
          savings:
            browserClientHostedPageInventoryByteLength([page]) -
            browserClientHostedPageInventoryByteLength([withoutUrl]),
          withoutUrl
        }
      ]
    })
    .sort(
      (left, right) =>
        right.savings - left.savings ||
        compareBrowserPageIds(left.browserPageId, right.browserPageId)
    )
  for (const candidate of optionalUrls) {
    if (inventoryBytes <= BROWSER_CLIENT_HOST_PAGE_INVENTORY_MAX_BYTES) {
      break
    }
    inventory[candidate.index] = candidate.withoutUrl
    inventoryBytes -= candidate.savings
  }
  const prepared = BrowserClientHostedPageInventoryList.safeParse(inventory)
  return prepared.success ? prepared.data : undefined
}

/** Include user navigation so restored pages reopen where the guest was left. */
export function recordBrowserClientPagePublishedUrl(
  pages: ReadonlyMap<
    string,
    { generation: number; inventory: BrowserClientHostedPageInventory; metadataRevision?: number }
  >,
  params: unknown,
  freedPages?: ReadonlyMap<
    string,
    { inventory: BrowserClientHostedPageInventory; metadataRevision?: number }
  >
): void {
  const metadata = BrowserClientPageMetadataParams.safeParse(params)
  if (!metadata.success) {
    return
  }
  const { browserPageId, pageHostGeneration, revision, url } = metadata.data
  const page = pages.get(browserPageId)
  if (page && page.generation === pageHostGeneration) {
    page.metadataRevision = Math.max(page.metadataRevision ?? 0, revision)
    page.inventory = updateBrowserClientPageInventoryCurrentUrl(page.inventory, url)
    return
  }
  const freed = freedPages?.get(browserPageId)
  if (freed && freed.inventory.pageHostGeneration === pageHostGeneration) {
    freed.metadataRevision = Math.max(freed.metadataRevision ?? 0, revision)
  }
}

export function updateBrowserClientPageInventoryCurrentUrl(
  inventory: BrowserClientHostedPageInventory,
  currentUrl: string
): BrowserClientHostedPageInventory {
  currentUrl = isChromeExtensionSchemeUrl(currentUrl)
    ? 'about:blank'
    : redactKagiSessionToken(currentUrl)
  if (currentUrl.length > BROWSER_CLIENT_HOST_PAGE_INVENTORY_URL_MAX_LENGTH) {
    return Object.freeze(omitBrowserClientPageInventoryUrl(inventory))
  }
  return Object.freeze({ ...inventory, currentUrl })
}

function omitBrowserClientPageInventoryUrl(
  inventory: BrowserClientHostedPageInventory
): BrowserClientHostedPageInventory {
  const withoutUrl = { ...inventory }
  delete withoutUrl.currentUrl
  return withoutUrl
}

function browserClientPageRendererIsCurrent(renderer: BrowserClientPageRenderer): boolean {
  try {
    return renderer.isCurrent()
  } catch {
    return false
  }
}

function browserRouteGuestLifecycleClaimIsCurrent(
  lifecycleClaim: BrowserRouteGuestLifecycleClaim
): boolean {
  try {
    return lifecycleClaim.isCurrent()
  } catch {
    return false
  }
}

function compareBrowserPageIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}
