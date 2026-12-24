// A page a paired computer hosts for this runtime, as its registry records it.
import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import { redactExtensionClientPageMetadata } from '../../../../shared/browser/client-hosting/browser-client-page-metadata-protocol'
import type { RuntimeBrowserClientPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'

const MAX_IDENTITY_LENGTH = 256

export type RuntimeBrowserClientPage = Readonly<{
  browserPageId: string
  /** The tab list it is in: its workspace, or for a teammate's page in a shared agent's Home their
   *  own workspace there. Its folder, host and devices know it as the Home (`toWireWorkspaceId`). */
  workspaceId: string
  browserProfileId: string
  executionHostKey: string
  placement: RuntimeBrowserClientPlacement
  /** Retain paired-device identity after lease loss so returning hosts can authenticate page recovery. */
  pairedDeviceId?: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Remote-safe icon the hosting desktop reported; null until it reports one. */
  faviconUrl?: string | null
  active: boolean
  metadataRevision: number
}>

export type RuntimeBrowserClientPageInput = Pick<
  RuntimeBrowserClientPage,
  | 'browserPageId'
  | 'workspaceId'
  | 'browserProfileId'
  | 'executionHostKey'
  | 'placement'
  | 'url'
  | 'loading'
  | 'active'
> &
  Partial<
    Pick<
      RuntimeBrowserClientPage,
      'pairedDeviceId' | 'title' | 'canGoBack' | 'canGoForward' | 'metadataRevision'
    >
  >

export type RuntimeBrowserPageUpdate = Partial<
  Pick<RuntimeBrowserClientPage, 'url' | 'title' | 'loading' | 'canGoBack' | 'canGoForward'>
>

export type RuntimeBrowserPageMetadata = Pick<
  RuntimeBrowserClientPage,
  'url' | 'title' | 'loading' | 'canGoBack' | 'canGoForward' | 'faviconUrl' | 'metadataRevision'
>

/** An ephemeral popup window owned by a client-hosted page; never persisted to tabs or layout. */
export type RuntimeBrowserClientPopup = Readonly<{
  browserPageId: string
  /** Hosting desktop's local popup-<wcId>; equals browserPageId unless disambiguated across desktops. */
  remotePopupPageId: string
  openerBrowserPageId: string
  workspaceId: string
  browserProfileId: string
  executionHostKey: string
  placement: RuntimeBrowserClientPlacement
  pairedDeviceId?: string
  url: string
  title: string
  loading: boolean
  metadataRevision: number
}>

/** The one tab list a page is in, read from its record: its workspace (`workspaceId`). */
export type ClientPageList = Pick<RuntimeBrowserClientPage, 'workspaceId'>

export type ClosePopupOutcome =
  | { accepted: true }
  | { accepted: false; reason: 'absent' }
  | { accepted: false; reason: 'stale'; storedRevision: number }

export type LocalPopupConflictDetector = Readonly<{
  hasLocalEngine?: () => boolean
  hasLocalPopupId: (browserPageId: string) => boolean
}>

export function freezeClientPage(page: RuntimeBrowserClientPage): RuntimeBrowserClientPage {
  return Object.freeze(redactBrowserMetadata(redactExtensionClientPageMetadata(page)))
}

export function freezeClientPopup(
  opener: RuntimeBrowserClientPage,
  publicId: string,
  update: { browserPageId: string; url: string; title: string; loading: boolean; revision: number }
): RuntimeBrowserClientPopup {
  const sanitized = redactBrowserMetadata(
    redactExtensionClientPageMetadata({ url: update.url, title: update.title })
  )
  return Object.freeze({
    browserPageId: publicId,
    remotePopupPageId: update.browserPageId,
    openerBrowserPageId: opener.browserPageId,
    workspaceId: opener.workspaceId,
    browserProfileId: opener.browserProfileId,
    executionHostKey: opener.executionHostKey,
    placement: opener.placement,
    ...(opener.pairedDeviceId ? { pairedDeviceId: opener.pairedDeviceId } : {}),
    url: sanitized.url,
    title: sanitized.title,
    loading: update.loading,
    metadataRevision: update.revision
  })
}

export function createPublishedClientPage(
  input: RuntimeBrowserClientPageInput,
  workspaceId: string,
  active: boolean
): RuntimeBrowserClientPage {
  return freezeClientPage({
    ...input,
    workspaceId,
    active,
    placement: Object.freeze({ ...input.placement }),
    title: input.title ?? 'Browser',
    canGoBack: input.canGoBack ?? false,
    canGoForward: input.canGoForward ?? false,
    metadataRevision: input.metadataRevision ?? 0
  })
}

export function assertClientPageInputIdentities(input: RuntimeBrowserClientPageInput): void {
  assertClientPageIdentity(input.browserPageId)
  assertClientPageIdentity(input.workspaceId)
  assertClientPageIdentity(input.browserProfileId)
  assertClientPageIdentity(input.executionHostKey)
}

export function assertClientPageIdentity(value: string): void {
  if (typeof value !== 'string' || value.length < 1 || value.length > MAX_IDENTITY_LENGTH) {
    throw new Error('browser_runtime_page_identity_invalid')
  }
}
