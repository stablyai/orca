import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getWorkspaceAttachments } from '../../../../src/shared/workspace-attachments/workspace-attachments'
import { getWorkspaceAttachmentUrlScope } from '../../../../src/shared/workspace-attachments/workspace-attachment-normalization'
import type { WorkspaceAttachment } from '../../../../src/shared/worktree/types'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'

/** A workspace started from tasks, with what a task's row says about it. */
export type TaskWorkspace = {
  worktreeId: string
  repoId: string
  name: string
  project: string
  /** The server it runs on; absent on the paired computer. */
  executionHost?: ExecutionHostId
  agent: 'needs-you' | 'working' | null
  agentType: string | null
  attachments: WorkspaceAttachment[]
}

function agentStateOf(row: Worktree): TaskWorkspace['agent'] {
  const status = hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null
  return status === 'permission' ? 'needs-you' : status === 'working' ? 'working' : null
}

function attachmentsOf(row: Worktree): WorkspaceAttachment[] {
  const pr = row.linkedPR
  const attachments = getWorkspaceAttachments({
    linkedItems: row.linkedItems,
    linkedIssue: row.linkedIssue ?? null,
    linkedGitLabMR: row.linkedGitLabMR ?? null,
    linkedGitLabIssue: row.linkedGitLabIssue ?? null,
    linkedLinearIssue: row.linkedLinearIssue ?? null
  })
  // The branch's own PR counts even when nobody linked it.
  return pr
    ? [...attachments, { provider: 'github', type: 'pr', number: pr.number, url: pr.url }]
    : attachments
}

/** The host's workspaces that name a task, with what the Tasks rows show. */
export function linkedTaskWorkspaces(rows: readonly Worktree[]): TaskWorkspace[] {
  return rows.flatMap((row) => {
    const attachments = attachmentsOf(row)
    if (attachments.length === 0) {
      return []
    }
    const host = parseExecutionHostId(row.hostId)
    const latest = [...(row.agents ?? [])]
      .filter((agent) => agent.agentType)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    return [
      {
        worktreeId: row.worktreeId,
        repoId: row.repoId,
        name: row.displayName,
        project: row.repo,
        ...(host?.kind === 'runtime' ? { executionHost: host.id } : {}),
        agent: agentStateOf(row),
        agentType: latest?.agentType ?? null,
        attachments
      }
    ]
  })
}

const sameText = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined && a.toLowerCase() === b?.toLowerCase()

/** The same number in another repository is another task: the page address decides, else the repository. */
function sameRepository(
  attachment: WorkspaceAttachment,
  workspace: TaskWorkspace,
  source: { url: string; repoId: string }
): boolean {
  const linked = getWorkspaceAttachmentUrlScope(attachment)
  const listed = getWorkspaceAttachmentUrlScope({ ...attachment, url: source.url })
  return linked && listed
    ? sameText(linked, listed)
    : (attachment.repoId ?? workspace.repoId) === source.repoId
}

function attachmentNames(
  attachment: WorkspaceAttachment,
  workspace: TaskWorkspace,
  item: TaskItem
): boolean {
  if (attachment.provider !== item.provider) {
    return false
  }
  if (item.provider === 'github' || item.provider === 'gitlab') {
    return (
      attachment.type === item.source.type &&
      attachment.number === item.source.number &&
      sameRepository(attachment, workspace, item.source)
    )
  }
  const key = attachment.identifier ?? attachment.linearIdentifier ?? attachment.jiraIdentifier
  if (item.provider === 'linear') {
    const { workspaceId, identifier } = item.source
    return (
      sameText(key, identifier) &&
      (!attachment.linearWorkspaceId ||
        !workspaceId ||
        attachment.linearWorkspaceId === workspaceId)
    )
  }
  if (item.provider !== 'jira' || !sameText(key, item.source.key)) {
    return false
  }
  // Two sites can use the same key.
  const site = siteOf(attachment.url)
  return !site || site === siteOf(item.source.url)
}

function siteOf(url: string | undefined): string | null {
  return url && URL.canParse(url) ? new URL(url).host : null
}

const AGENT_RANK = { 'needs-you': 2, working: 1 } as const

/** The workspace working on a task; of several, the one whose agent needs you, then one still working. */
export function workspaceForTask(
  item: TaskItem,
  workspaces: readonly TaskWorkspace[]
): TaskWorkspace | null {
  const rank = ({ agent }: TaskWorkspace) => (agent ? AGENT_RANK[agent] : 0)
  return workspaces
    .filter((workspace) =>
      workspace.attachments.some((attachment) => attachmentNames(attachment, workspace, item))
    )
    .reduce<TaskWorkspace | null>(
      (best, workspace) => (best && rank(best) >= rank(workspace) ? best : workspace),
      null
    )
}
