import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type {
  BrowserClientPageRendererIdentity,
  BrowserClientPageRetiredGuest
} from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'

export type BrowserClientPageRenderer = {
  rendererWebContentsId: number
  isCurrent(): boolean
  mountPage(
    page: Readonly<BrowserClientPageRendererIdentity>,
    signal: AbortSignal,
    metadataRevision?: number
  ): Promise<{ webContentsId: number }>
  rekeyPage?(
    previous: Readonly<BrowserClientPageRendererIdentity>,
    next: Readonly<BrowserClientPageRendererIdentity>,
    signal: AbortSignal
  ): Promise<void>
  /** With `destroyedGuestId`, only frees the page that held that destroyed guest. */
  retirePage(
    page: Readonly<BrowserClientPageRendererIdentity>,
    destroyedGuestId?: number
  ): void | BrowserClientPageRetiredGuest | Promise<void | BrowserClientPageRetiredGuest>
}

export function pickPageRenderer(
  select: (id?: number) => BrowserClientPageRenderer,
  preferredId: number | undefined,
  targetId?: number
): BrowserClientPageRenderer {
  if (targetId !== undefined) {
    return select(targetId)
  }
  try {
    if (preferredId !== undefined) {
      return select(preferredId)
    }
  } catch {
    // Previous window closed; fall back to an active window.
  }
  return select()
}

export function browserClientPageIdentity(
  page: Pick<BrowserClientHostCommandEvent, 'browserPageId' | 'pageHostGeneration'>,
  partition: string
): Readonly<BrowserClientPageRendererIdentity> {
  return {
    partition,
    browserPageId: page.browserPageId,
    pageHostGeneration: page.pageHostGeneration
  }
}
