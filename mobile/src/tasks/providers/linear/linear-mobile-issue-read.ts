export type LinearMobileIssue = {
  id: string
  workspaceId?: string
  workspaceName?: string
  identifier: string
  title: string
  description?: string
  url: string
  /** Linear's suggested Git branch; older hosts omit it. */
  branchName?: string
  /** `position` orders statuses of one type; older hosts omit it. */
  state: { name: string; type: string; color: string; position?: number }
  team: { id: string; name: string; key: string }
  project?: { id: string; name: string; url?: string; color?: string }
  subIssues?: Array<{ id: string; identifier: string; title: string; url: string }>
  labels: string[]
  labelIds?: string[]
  assignee?: { id?: string; displayName: string }
  estimate?: number | null
  priority: number
  /** Older hosts omit it. */
  createdAt?: string
  updatedAt: string
}
