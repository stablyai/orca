import type { RuntimeMobileSessionTabsSnapshot } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { SessionTitlePublisher } from '../session-tabs/publication/session-title-publisher'

export type ScopedTitleAuthorityObserver = {
  record: (worktreeId: string) => void
  recordOwnershipChange: (
    previousOwned: ReadonlySet<string>,
    nextOwned: ReadonlySet<string>
  ) => void
}

export type AcceptedRendererMobileSnapshot = {
  windowId?: number
  publicationEpoch: string
  rendererVersion: number
  rendererTabCount: number
  rendererTabIdentityKeys: ReadonlySet<string>
  titlePublisher?: SessionTitlePublisher
} & Pick<RuntimeMobileSessionTabsSnapshot, 'worktreeInstanceId' | 'browserPageInventory'>

export type RemovedMobileSessionWorktree = {
  removedPublicationEpoch?: string
  // Rejected frames still count as renderer-published; suppress unchanged-list resync loops.
  rejectedPublication?: boolean
}

export type PendingMobileTerminalCreate = {
  activate: boolean
  paired: boolean
  selectIfNoActiveTab: boolean
  viewMode?: 'terminal' | 'chat'
  /** Retain launch delivery over bare renderer PTYs; silent settlement would lose the command (STA-3214). */
  startupCommand?: string
}
