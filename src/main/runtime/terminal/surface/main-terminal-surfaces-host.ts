import type { PaneStartFactOf } from './pane-start-statuses'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  RuntimeSyncWindowGraph,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorkspaceLayoutReads } from './workspace-layout-stream'
import type { BoundTerminal } from './terminal-surface-index'
import type { WorkspaceViewReport } from '../../view-facts/workspace-view-reports'
import type { BrowserTabLiveRowFields } from '../../../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { MainSessionTabRows } from '../../session-tabs/layout/main-session-tab-rows'

export type MainTerminalSurfacesHost = {
  store: () =>
    | (Pick<RuntimeStore, 'getWorkspaceSessionHostIds' | 'getSettings' | 'getWorkspaceSession'> &
        Partial<
          Pick<
            RuntimeStore,
            'onStateWritten' | 'onWorktreeMetaWritten' | 'getAllWorkspaceSessionPartitionIds'
          >
        >)
    | null
  /** Main's one layout projection. */
  reads: () => WorkspaceLayoutReads
  homeHostId: (key: string) => WorkspaceSessionPartitionId | null
  /** Identity token of the cached worktree listing; a change may alter twin-repo routing. */
  routeListingToken?: () => unknown
  /** Excludes pure-client paired runtime:* partitions from TerminalSurfaceIndex. */
  isExcludedPartition?: (hostId: WorkspaceSessionPartitionId) => boolean
  /** The PTY registry's terminal of that id, or null. */
  registered: (ptyId: string) => BoundTerminal | null
  /** Whether the host certified the terminal exited (not merely disconnected or unverifiable). */
  exited: (ptyId: string) => boolean
  /** Subscribes to PTY registration, liveness, incarnation, or worktree changes (`null` means any PTY). */
  onPtyStateChanged?: (listener: (ptyId: string | null) => void) => () => void
  /** Whether the currently installed graph leaf already exposes `ptyId` as connected and writable. */
  isLeafBoundToPty?: (tabId: string, leafId: string, ptyId: string) => boolean
  /** Main's start status of a pane, as the layout stream publishes it. */
  paneStartFact: PaneStartFactOf
  /** The graph authority now, when its graph is ready; null otherwise. */
  readyGraphPublisher: () => number | null
  /** True while a host desktop window is attached and awaiting its first authoritative graph sync. */
  awaitingAuthoritativeWindowSync?: () => boolean
  /** Installs a graph under the publisher's authority, as the window's own publication does. */
  publish: (windowId: number, graph: RuntimeSyncWindowGraph) => void
  /** The session.tabs rows the runtime holds, by workspace. */
  heldRows: () => ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>
  /** Stores a workspace's rows and pushes them to its subscribers; returns true when held rows changed. */
  replaceHeldRows: (
    worktreeId: string,
    next: RuntimeMobileSessionTabsSnapshot,
    projectedOrder?: MainSessionTabRows
  ) => boolean | void
  /** The rows less every terminal the exit filters retire and every launch draft already sent. */
  fenceRows: (rows: RuntimeMobileSessionTabsSnapshot) => RuntimeMobileSessionTabsSnapshot
  /** Side-effect-free fence read for test-only cache verification. */
  fenceRowsReadOnly?: (rows: RuntimeMobileSessionTabsSnapshot) => RuntimeMobileSessionTabsSnapshot
  /** The client view a workspace's rows follow (view-facts/workspace-view-reports.ts). */
  viewOf: (worktreeId: string) => WorkspaceViewReport | null
  /** The epoch main's rows go out under: the host window's generation, else a headless epoch
   *  (headless activation reads that prefix), kept while the publisher stays the same. */
  publicationEpoch: (previous: string | undefined) => string
  worktreeInstanceId: (worktreeId: string) => string | undefined
  /** Pages the runtime runs in the workspace: client-hosted, offscreen, or saved and not started. */
  runtimePageIds: (worktreeId: string) => ReadonlySet<string>
  /** A browser tab's live row fields from the guests main holds for its pages. */
  livePage: (row: RuntimeMobileSessionBrowserTab) => BrowserTabLiveRowFields
  /** Whether a held browser row is a page the runtime runs that main's layout does not list. */
  keepsRuntimePage: (
    held: RuntimeMobileSessionTabsSnapshot,
    row: RuntimeMobileSessionBrowserTab
  ) => boolean
  /** External non-layout row changes since `since`; `dirty === null` means refresh all workspaces. */
  externalRowChanges?: (
    since: unknown
  ) => { cursor: unknown; dirty: ReadonlySet<string> | null } | undefined
  /** True while app quit is underway; suppresses projection/row refreshes until quit aborts. */
  isQuitting?: () => boolean
}
