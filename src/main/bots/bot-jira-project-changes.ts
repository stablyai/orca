import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { getWorkspaceAttachments } from '../../shared/workspace-attachments/workspace-attachments'
import { parseJiraIssueUrl } from '../../shared/jira/jira-issue-url'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { WorktreeMetaWriteListener } from '../persistence/loading-store/profile-writing/write-scheduling'

function jiraIssues(meta: WorktreeMeta | undefined): string[] {
  return getWorkspaceAttachments(meta)
    .flatMap((item) => {
      const jira = item.provider === 'jira' && item.url ? parseJiraIssueUrl(item.url) : null
      return jira ? [JSON.stringify([jira.origin, jira.sitePath, jira.issueKey])] : []
    })
    .sort()
}

export function botsAffectedByJiraWrite(
  projects: ReadonlyMap<string, string>,
  { hostId, worktreeId, previous, next }: Parameters<WorktreeMetaWriteListener>[0]
): string[] {
  if (projects.size === 0 || hostId !== LOCAL_EXECUTION_HOST_ID) {
    return []
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const botIds = [...projects].flatMap(([bot, project]) => (project === repoId ? [bot] : []))
  if (!botIds.length) {
    return []
  }
  const eligibilityChanged =
    previous?.instanceId !== next.instanceId ||
    Boolean(previous?.isArchived) !== next.isArchived ||
    Boolean(previous?.botOwner && !previous.botOwner.released) !==
      Boolean(next.botOwner && !next.botOwner.released)
  if (
    !eligibilityChanged &&
    previous?.linkedItems === next.linkedItems &&
    previous?.linkedWorkItem === next.linkedWorkItem
  ) {
    return []
  }
  const before = jiraIssues(previous)
  const after = jiraIssues(next)
  return before.length !== after.length ||
    before.some((issue, i) => issue !== after[i]) ||
    (eligibilityChanged && after.length > 0)
    ? botIds
    : []
}

export function watchBotJiraProjects(
  store: RuntimeStore | null,
  publish: (botIds: string[]) => void
): Map<string, string> {
  const projects = new Map<string, string>()
  store?.onWorktreeMetaWritten?.((write) => {
    const affected = botsAffectedByJiraWrite(projects, write)
    if (affected.length) {
      publish(affected)
    }
  })
  return projects
}
