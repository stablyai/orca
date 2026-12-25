import type {
  RuntimeRendererSyncWindowGraph,
  RuntimeSyncWindowGraph
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  ScopedSessionTitleAuthority,
  SessionTitleAuthority
} from '../session-tabs/publication/session-title-publisher'
import type { ComposedGraphDelta } from '../terminal/surface/incremental-main-surface-composer'
import type { InstalledWindowGraphActivityDelta } from './incremental-window-graph-host'
import type { MainOwnershipWatch } from './main-ownership-watch'

/** One graph on its way in, once its publisher is admitted and main's own panes are merged into it. */
export type IncomingWindowGraph = {
  readonly windowId: number
  /** This window is the one in charge, not one of the others beside it. */
  readonly isAuthoritative: boolean
  readonly graph: RuntimeSyncWindowGraph
  /** What the window sent, before main's panes were merged. */
  readonly rendererGraph: RuntimeSyncWindowGraph | RuntimeRendererSyncWindowGraph
  /** Null when main did not compose the graph, so nothing says what changed. */
  readonly graphDelta: ComposedGraphDelta | null
  readonly rendererGeneration: string | null | undefined
  readonly mainOwnership: MainOwnershipWatch
  readonly scopedTitleAuthority: ScopedSessionTitleAuthority | null
  readonly previousTitleAuthority: SessionTitleAuthority | null
}

export type AppliedGraph = {
  /** Lists the window must send again. */
  mobileSessionResyncWorktrees: Set<string>
  /** What changed for the sidebar; null after a full install, whose panes must be compared. */
  activityDelta: InstalledWindowGraphActivityDelta | null
}
