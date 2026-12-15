import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type {
  BrowserCookieImportResult,
  BrowserCookieImportSummary
} from '../../../../../shared/browser/workspaces/browser-workspace-types'

export type BrowserCookieImportExecutionResult = BrowserCookieImportResult & {
  executionHostId: ExecutionHostId
  executionHostLabel: string
  // Why: for a remote environment the import silently runs on either machine; toasts must say which.
  executionMachine: 'client' | 'remote'
  executionRemoteEnvironment: boolean
}

/** A page browsing through an SSH host keeps cookies in that host's jar, not the profile's. */
export type BrowserSshPageCookieImportRoute = {
  sshTargetId: string
  hostLabel: string
}

/** The jar a page's own import fills; Settings imports (no route) follow the Settings host instead. */
export type BrowserPageCookieImportRoute =
  | { kind: 'local' }
  | ({ kind: 'ssh' } & BrowserSshPageCookieImportRoute)
  /** A server's page this desktop hosts: its jar depends on the page's profile and network host. */
  | { kind: 'client-host'; environmentId: string; browserPageId: string; hostLabel: string }

export type BrowserSessionImportState = {
  profileId: string
  status: 'idle' | 'importing' | 'success' | 'error'
  summary: BrowserCookieImportSummary | null
  error: string | null
}
