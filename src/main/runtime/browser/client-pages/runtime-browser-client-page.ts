// A page a paired computer hosts for this runtime, as its registry records it.
import type { RuntimeBrowserClientPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'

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
