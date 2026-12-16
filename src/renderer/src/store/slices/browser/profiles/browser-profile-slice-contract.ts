import type { ManagedBrowserProfileOwner } from '../../../../../../shared/browser/profiles/browser-profile-scope'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type {
  BrowserCookieImportSummary,
  BrowserSessionProfile
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserPageCookieImportRoute,
  BrowserCookieImportExecutionResult,
  NewBrowserTabProfile
} from '../browser-slice-contract'

export type BrowserCookieImportHost = {
  environmentId: string
  hostLabel: string
} & (
  | { machine: 'client'; pairingRevision: number | null }
  | { machine: 'remote'; pairingRevision: number }
)

export type BrowserCookieFileImportTarget = {
  hostId: ExecutionHostId
  profileId: string
  pairingRevision: number | null
  pageRoute?: BrowserPageCookieImportRoute
}

export type BrowserDetection = Pick<
  BrowserProfileSlice,
  'detectedBrowsers' | 'detectedBrowsersHost'
>

export type BrowserProfileSlice = {
  browserSessionProfiles: BrowserSessionProfile[]
  browserSessionProfilesByHostId: Partial<Record<ExecutionHostId, BrowserSessionProfile[]>>
  browserSessionHostIdOverride: ExecutionHostId | null
  setBrowserSessionHostId: (hostId: ExecutionHostId) => Promise<void>
  browserSessionImportState: {
    profileId: string
    status: 'idle' | 'importing' | 'success' | 'error'
    summary: BrowserCookieImportSummary | null
    error: string | null
  } | null
  /** Loads one host's profiles; defaults to the host Browser settings is showing. */
  fetchBrowserSessionProfiles: (hostId?: ExecutionHostId) => Promise<void | {
    hostId: ExecutionHostId
    environmentId: string
    pairingRevision: number | undefined
    profiles: BrowserSessionProfile[]
    executorRuntimeId?: string
  }>
  /** Creates on hostId's browser, or the Settings host's when omitted. */
  createBrowserSessionProfile: (
    scope: 'isolated' | 'imported',
    label: string,
    hostId?: ExecutionHostId
  ) => Promise<BrowserSessionProfile | null>
  deleteBrowserSessionProfile: (profileId: string) => Promise<boolean>
  /** A repo's or workspace's own local profile, at once; a placeholder until main first creates it. */
  ensureManagedBrowserSessionProfile: (
    owner: ManagedBrowserProfileOwner,
    label: string
  ) => NewBrowserTabProfile
  /** A removed repo's or workspace's own profile goes with it, whichever host ran the removal. */
  deleteManagedBrowserSessionProfile: (owner: ManagedBrowserProfileOwner) => Promise<void>
  /** Managed profiles main has not finished creating; their pages must not mount on any other partition. */
  managedBrowserProfileStatusById: Record<string, 'pending' | 'failed'>
  importCookiesToProfile: (
    target: BrowserCookieFileImportTarget
  ) => Promise<BrowserCookieImportExecutionResult>
  clearBrowserSessionImportState: () => void
  detectedBrowsers: {
    family: string
    label: string
    profiles: { name: string; directory: string; account?: string }[]
    selectedProfile: string
  }[]
  detectedBrowsersLoaded: boolean
  // Record detector machine for import menus; null while settings target local host.
  detectedBrowsersHost: BrowserCookieImportHost | null
  fetchDetectedBrowsers: () => Promise<BrowserDetection>
  importCookiesFromBrowser: (
    profileId: string,
    browserFamily: string,
    browserProfile?: string,
    pageRoute?: BrowserPageCookieImportRoute | null,
    /** Registrable domains (e.g. "github.com") to import; omitted imports every site. */
    sites?: readonly string[],
    detectedHost?: BrowserCookieImportHost | null
  ) => Promise<BrowserCookieImportExecutionResult>
  /** Clears every store of one host's profile: a paired server's on both machines. `pairingRevision` is the one the person confirmed. */
  clearBrowserProfileCookies: (target: {
    hostId: ExecutionHostId
    profileId: string
    pairingRevision?: number
    /** The paired server advertises browser.profile-cookie-clear.v1. */
    serverClearsAnyProfile?: boolean
  }) => Promise<boolean | 'server-only' | 'desktop-only'>
}
