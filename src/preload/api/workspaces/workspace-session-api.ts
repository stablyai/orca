import type { WindowViewRecord } from '../../../shared/workspace-layout/persistence/window-view-record'
import type { IssueInfo, PRInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  WorkspaceSessionEntriesPatch,
  WorkspaceSessionEntriesPatchResult
} from '../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionSetOptions,
  WorkspaceSessionSetResult
} from '../../../shared/workspace-session/workspace-session-set'
import type { TerminalSurfaceCloseTarget } from '../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { ReopenedText } from '../../../shared/workspace-session/recovered-text'
import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'

import type {
  BrowserHistoryEdit,
  BrowserHistoryRequest
} from '#shared/workspace-session/browser-history-edit'

export type WorkspaceSessionApi = {
  session: {
    // Omitted hostId selects the local persistence partition; workspaceKeys scopes move-in reads to O(|keys|).
    get: (
      hostId?: ExecutionHostId,
      options?: {
        readonly workspaceKeys?: readonly string[]
        readonly deferHydrationConfirm?: boolean
      }
    ) => Promise<WorkspaceSessionState>
    /** Read persisted partitions at boot; the host catalog may omit some. */
    listHostIds: () => Promise<ExecutionHostId[]>
    set: (
      args: WorkspaceSessionState,
      hostId?: ExecutionHostId,
      options?: WorkspaceSessionSetOptions
    ) => Promise<WorkspaceSessionSetResult | void>
    /** `view`: main-owned layouts' view record of the partition; the patch then carries no layout fields. */
    patch: (
      args: WorkspaceSessionPatch,
      hostId?: ExecutionHostId,
      view?: WindowViewRecord
    ) => Promise<void>
    /** Changed keys only; absent where the session store takes whole fields (paired web client). */
    patchEntries?: (
      args: WorkspaceSessionEntriesPatch,
      hostId?: ExecutionHostId,
      /** Main-owned layouts: the window's view record of the workspaces whose entries changed. */
      view?: WindowViewRecord
    ) => Promise<WorkspaceSessionEntriesPatchResult>
    /** Absent in the web client, which has one window per saved session. */
    editBrowserHistory?: (edit: BrowserHistoryRequest) => Promise<void>
    onBrowserHistoryEdited?: (callback: (edit: BrowserHistoryEdit) => void) => () => void
    /** Commits a terminal tab or split-pane close into main's membership. */
    closeTerminalSurface: (args: {
      worktreeId: string
      target: TerminalSurfaceCloseTarget
      reason?: 'user' | 'cleanup'
    }) => Promise<void>
    /** `unsavedTexts` also writes the texts kept for paired servers; other callers must not fail on those. */
    flush: (options?: { unsavedTexts?: boolean }) => Promise<void>
    /** Confirm the renderer applied a move-in rehydration read for the given workspaces so main can lift unhydrated protection. */
    confirmRehydration?: (
      hostId: ExecutionHostId,
      workspaceKeys: readonly string[]
    ) => Promise<void>
    /** Release main's pending runtime move-in rehydration barrier after retries exhaust. */
    releaseRehydrationBarrier?: (hostId: ExecutionHostId) => Promise<void>
    /** Report this window's handover settlement for a layout.remoteClient.v1 server; resolves true once all live windows settle. */
    setPureClientFrozen?: (environmentId: string, frozen: boolean) => Promise<boolean | void>
    /** Subscribe to main's broadcast when a pure-client server freezes or unfreezes across all live windows. */
    onPureClientFrozenChanged?: (
      callback: (payload: { environmentId: string; frozen: boolean }) => void
    ) => () => void
    /** List environment IDs whose runtime:* partition is frozen on the pure-client path. */
    listPureClientFrozen?: () => Promise<string[]>
    /** One key per file whose unsaved text this computer stores for a paired server. */
    listUnsavedServerFiles?: (environmentId: string) => Promise<string[]>
    /** Save incremental desktop-only view changes (local webview pages, unsaved drafts) for a pure-client paired server outside profile-state.db. */
    beginEdit?: (environment: string | null, id: string) => Promise<string>
    endEdit?: (ticket: string) => Promise<boolean>
    savePureClientDesktopOverlay?: (
      environmentId: string,
      patch: PureClientDesktopOverlayPatch
    ) => Promise<void>
    /** Files of their own are saved with these texts, so main's waiting copies go. */
    forgetRecoveredTexts?: (texts: readonly ReopenedText[]) => Promise<boolean[]>
    readTerminalScrollback: (args: { ref: string }) => Promise<string | null>
  }
  cache: {
    getGitHub: () => Promise<{
      pr: Record<string, { data: PRInfo | null; fetchedAt: number }>
      issue: Record<string, { data: IssueInfo | null; fetchedAt: number }>
    }>
    setGitHub: (args: {
      cache: {
        pr: Record<string, { data: PRInfo | null; fetchedAt: number }>
        issue: Record<string, { data: IssueInfo | null; fetchedAt: number }>
      }
    }) => Promise<void>
  }
}
