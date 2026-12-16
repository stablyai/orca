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
  retirePage(
    page: Readonly<BrowserClientPageRendererIdentity>
  ): void | BrowserClientPageRetiredGuest | Promise<void | BrowserClientPageRetiredGuest>
}

export function selectPreferredBrowserClientPageRenderer(
  selectRenderer: (rendererWebContentsId?: number) => BrowserClientPageRenderer,
  preferredId: number | undefined,
  targetId?: number
): BrowserClientPageRenderer {
  if (targetId !== undefined) {
    return selectRenderer(targetId)
  }
  if (preferredId !== undefined) {
    try {
      return selectRenderer(preferredId)
    } catch {
      // Previous window closed; fall back to an active window.
    }
  }
  return selectRenderer()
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
