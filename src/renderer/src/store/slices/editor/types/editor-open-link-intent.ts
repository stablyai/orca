import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A link's source, captured before async path resolution. */
export type EditorOpenLinkIntent = {
  workspaceId: string
  sourceTabId: string
  /** The source tab's owning host at capture; null when the tab carries none. */
  hostId: ExecutionHostId | null
  /** Set only for "Open in new tab"; otherwise follow the source tab's current group. */
  rightOnly?: boolean
  targetGroupId?: string
}

/** The view an open actually created or reused; the file id alone names only the document. */
export type EditorOpenResult = {
  fileId: string
  viewStateId: string
  groupId: string
}
