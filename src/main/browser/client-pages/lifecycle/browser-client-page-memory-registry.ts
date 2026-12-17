import type { BrowserClientPageWakeOutcome } from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'

/** One paired server's This-device pages, as Memory Saver's discard IPC and notice see them. */
export type BrowserClientPageMemoryOwner = {
  ownsGuest(browserPageId: string, guestId: number): boolean
  canFree(browserPageId: string, guest: Electron.WebContents): boolean
  free(
    browserPageId: string,
    guest: Electron.WebContents,
    admitted: () => boolean
  ): Promise<boolean>
  wake(
    browserPageId: string,
    targetRendererWebContentsId?: number,
    expectedPageHostGeneration?: number,
    options?: { force?: boolean }
  ): Promise<BrowserClientPageWakeOutcome> | null
  cancelRelocationFromSource?(browserPageId: string, sourceRendererId: number): void
  hasSyncProtectedPageInRenderer?(
    rendererWebContentsId: number,
    browserPageIds?: readonly string[]
  ): boolean
  hasProtectedPageInRenderer?(
    rendererWebContentsId: number,
    browserPageIds?: readonly string[],
    signal?: AbortSignal
  ): Promise<boolean>
}

const owners = new Set<BrowserClientPageMemoryOwner>()

export function registerBrowserClientPageMemoryOwner(
  owner: BrowserClientPageMemoryOwner
): () => void {
  owners.add(owner)
  return () => owners.delete(owner)
}

/** A This-device guest: its paired-server executor, not page memory, frees and remakes it. */
export function isBrowserClientPageGuest(browserPageId: string, guestId: number): boolean {
  return [...owners].some((owner) => owner.ownsGuest(browserPageId, guestId))
}

export function canFreeBrowserClientPageGuest(
  browserPageId: string,
  guest: Electron.WebContents
): boolean {
  return [...owners].some((owner) => owner.canFree(browserPageId, guest))
}

/** Async commit after native beforeunload check: on true the page is freed and its guest is retired. */
export async function freeBrowserClientPageGuest(
  browserPageId: string,
  guest: Electron.WebContents,
  admitted: () => boolean
): Promise<boolean> {
  for (const owner of owners) {
    if (owner.ownsGuest(browserPageId, guest.id)) {
      return owner.free(browserPageId, guest, admitted)
    }
  }
  return false
}

/** Remakes a freed This-device page or relocates a live one into the requesting window. */
export async function wakeBrowserClientPageOutcome(
  browserPageId: string,
  targetRendererWebContentsId?: number,
  expectedPageHostGeneration?: number,
  options?: { force?: boolean }
): Promise<BrowserClientPageWakeOutcome> {
  for (const owner of owners) {
    const woken = owner.wake(
      browserPageId,
      targetRendererWebContentsId,
      expectedPageHostGeneration,
      options
    )
    if (woken) {
      return woken
    }
  }
  return 'unavailable'
}

export function cancelClientPageRelocationForSource(
  browserPageId: string,
  sourceRendererId: number
): void {
  for (const owner of owners) {
    owner.cancelRelocationFromSource?.(browserPageId, sourceRendererId)
  }
}

export function hasSyncProtectedClientPagesInRenderer(
  rendererWebContentsId: number | undefined,
  browserPageIds?: readonly string[]
): boolean {
  if (!rendererWebContentsId || (browserPageIds && browserPageIds.length === 0)) {
    return false
  }
  for (const owner of owners) {
    if (owner.hasSyncProtectedPageInRenderer?.(rendererWebContentsId, browserPageIds)) {
      return true
    }
  }
  return false
}

export async function hasProtectedClientPagesInRenderer(
  rendererWebContentsId: number | undefined,
  browserPageIds?: readonly string[],
  signal?: AbortSignal
): Promise<boolean> {
  if (!rendererWebContentsId || (browserPageIds && browserPageIds.length === 0)) {
    return false
  }
  for (const owner of owners) {
    if (
      owner.hasProtectedPageInRenderer &&
      (await owner.hasProtectedPageInRenderer(rendererWebContentsId, browserPageIds, signal))
    ) {
      return true
    }
  }
  return false
}

export function parseWakeClientPageRequest(args?: {
  browserPageId?: unknown
  pageHostGeneration?: unknown
  force?: unknown
}): { browserPageId: string; pageHostGeneration?: number; force: boolean } | null {
  const gen = args?.pageHostGeneration
  if (
    typeof args?.browserPageId !== 'string' ||
    (gen !== undefined && (typeof gen !== 'number' || !Number.isSafeInteger(gen) || gen < 1)) ||
    (args.force !== undefined && typeof args.force !== 'boolean')
  ) {
    return null
  }
  return {
    browserPageId: args.browserPageId,
    ...(gen !== undefined ? { pageHostGeneration: gen } : {}),
    force: args.force === true
  }
}

export async function wakeBrowserClientPage(
  browserPageId: string,
  targetRendererWebContentsId?: number,
  expectedPageHostGeneration?: number,
  options?: { force?: boolean }
): Promise<boolean> {
  return (
    (await wakeBrowserClientPageOutcome(
      browserPageId,
      targetRendererWebContentsId,
      expectedPageHostGeneration,
      options
    )) === 'woken'
  )
}
