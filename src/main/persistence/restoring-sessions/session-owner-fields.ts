import type { TerminalTab } from '../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

/** IDs a removed workspace's files may use in markdownFrontmatterVisible. */
export type RemovedOwnerFileIds = Set<string>

export function createMinimalPersistedTerminalTab(args: {
  worktreeId: string
  tabId: string
  ptyId: string
  existingTabCount: number
  startupCwd?: string
}): TerminalTab {
  const ordinal = args.existingTabCount + 1
  const defaultTitle = `Terminal ${ordinal}`
  return {
    id: args.tabId,
    ptyId: args.ptyId,
    worktreeId: args.worktreeId,
    title: defaultTitle,
    defaultTitle,
    customTitle: null,
    color: null,
    sortOrder: args.existingTabCount,
    createdAt: Date.now(),
    ...(args.startupCwd ? { startupCwd: args.startupCwd } : {})
  }
}

export function cloneWorkspaceSessionState(session: WorkspaceSessionState): WorkspaceSessionState {
  return structuredClone(session)
}

export type WorkspaceSessionOwnerRemovalOptions = {
  advanceTerminalTopologyRevision?: boolean | ((ownerKey: string) => boolean)
  /** The workspace is only missing from a scan: its unsaved texts stay. */
  keepsUnsavedTexts?: (ownerKey: string) => boolean
  /** A repeated scan: files kept for a text that never came go. */
  dropsTextlessFiles?: boolean
}
