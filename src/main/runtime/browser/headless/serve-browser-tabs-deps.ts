// What a headless host's saved browser tabs read and write through.

import type { BrowserBackend } from '../../../browser/browser-backend'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { LayoutApply } from './serve-browser-layout-applies'

export type ServeBrowserTabsDeps = {
  /** The page backend while no window hosts the browser tabs, else null. */
  backend: () => BrowserBackend | null
  /** No window hosts the browser tabs, so this saves them (with or without a page backend). */
  windowless: () => boolean
  livePageIds: (worktreeId: string) => ReadonlySet<string>
  /** Every workspace that holds a saved browser tab, whatever else it holds. */
  savedWorktreeIds: () => Iterable<string>
  session: (worktreeId: string) => WorkspaceSessionState | null
  hostId: (worktreeId: string) => WorkspaceSessionPartitionId
  save: (worktreeId: string, session: WorkspaceSessionState) => void
  equalizeGroupSplits: () => boolean
  /** `layout.apply` on one partition. */
  applyLayout?: LayoutApply
  /** Resolves once layout writes already queued in the store have committed. */
  afterQueuedWrites?: () => Promise<void>
}
