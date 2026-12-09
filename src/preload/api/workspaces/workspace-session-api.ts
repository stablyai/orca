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
  DesktopRelayWrite,
  DesktopRelayWriteResult,
  WorkspaceSessionSetOptions,
  WorkspaceSessionSetResult
} from '../../../shared/workspace-session/desktop-relay-write'
import type { TerminalSurfaceCloseTarget } from '../../../shared/workspace-layout/terminal-surfaces/terminal-surface-close-target'
import type { PureClientDesktopOverlayPatch } from '../../../shared/workspace-session/pure-client-desktop-overlay'

export type WorkspaceSessionApi = {
  session: {
    // Omitted hostId selects the local persistence partition.
    get: (hostId?: ExecutionHostId) => Promise<WorkspaceSessionState>
    /** Read persisted partitions at boot; the host catalog may omit some. */
    listHostIds: () => Promise<ExecutionHostId[]>
    /** `relays: 'separate'`: main keeps its relay ids, applying only `carried` by ownership. */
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
      /** This partition's relay ids, applied by ownership in the same write (see applyDesktopRelays). */
      relays?: DesktopRelayWrite['hosts'][number],
      /** Main-owned layouts: the window's view record of the workspaces whose entries changed. */
      view?: WindowViewRecord
    ) => Promise<WorkspaceSessionEntriesPatchResult>
    /** The relay-write version main supports; rejects on a main without it (and absent on the paired
     *  web client), which keep relay ids in ordinary saves. */
    desktopRelaysVersion?: () => Promise<number>
    /** The window's relay ids per host, applied by main to the keys the window owns. */
    applyDesktopRelays?: (args: DesktopRelayWrite) => Promise<DesktopRelayWriteResult>
    /** Commits a terminal tab or split-pane close into main's membership. */
    closeTerminalSurface: (args: {
      worktreeId: string
      target: TerminalSurfaceCloseTarget
      reason?: 'user' | 'cleanup'
    }) => Promise<void>
    flush: () => Promise<void>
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
    /** Save incremental desktop-only view changes (local webview pages, unsaved drafts) for a pure-client paired server outside profile-state.db. */
    savePureClientDesktopOverlay?: (
      environmentId: string,
      patch: PureClientDesktopOverlayPatch
    ) => Promise<void>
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
