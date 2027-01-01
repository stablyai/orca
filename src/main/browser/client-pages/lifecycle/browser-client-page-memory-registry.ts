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
    freedOnly?: boolean
  ): Promise<boolean> | null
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
export async function wakeBrowserClientPage(
  browserPageId: string,
  targetRendererWebContentsId?: number,
  expectedPageHostGeneration?: number,
  freedOnly = false
): Promise<boolean> {
  for (const owner of owners) {
    const woken = owner.wake(
      browserPageId,
      targetRendererWebContentsId,
      expectedPageHostGeneration,
      freedOnly
    )
    if (woken) {
      return woken
    }
  }
  return false
}
