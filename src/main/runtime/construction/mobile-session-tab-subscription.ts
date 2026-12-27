import type { RuntimeMobileSessionTabsResult } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SessionTabListName } from '../client/navigation/client-session-tab-selection'

export type MobileSessionTabSubscription = {
  listener: (
    snapshot: RuntimeMobileSessionTabsResult,
    changeSequence: number,
    delivery?: 'reconciliation'
  ) => void
  clientNavigationId?: string
  clientKind?: 'mobile' | 'runtime'
  observation?: 'caller'
  acceptsWorktree?: (worktree: string) => boolean
  /** The list a watcher named (`viewedTabListOf`); absent, the device's own (`tabOwnerOf`). */
  list?: SessionTabListName
  /** Reads chat tabs only, so a terminal pane's hook status builds no frame for it. */
  scope?: 'agent-sessions'
  /** False when the stream strips tabs[].chatStatus (non-mobile inventory streams). */
  readsChatStatus?: boolean
}
