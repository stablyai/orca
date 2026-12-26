import type { GitHubRepoSources } from '../mobile-tasks-provider-detail-types'
import {
  taskWorkspaceProjectLookup,
  type SourceRepo,
  repositoryUrlScope,
  urlScope
} from './task-workspace-project'
import { taskRepoId } from '../repositories/twin-repo-ids'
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
  if (!pr) {
    return attachments
  }
  // The branch and saved links can each be the only copy carrying the PR URL.
  for (const item of attachments) {
    if (item.provider !== 'github' || item.type !== 'pr' || item.number !== pr.number) {
      continue
    }
    if (!pr.url || item.url === pr.url) {
      return attachments
    }
    if (!item.url && !item.repoId && !item.taskSourceContext) {
      item.url = pr.url
      return attachments
    }
  }
  attachments.push({ provider: 'github', type: 'pr', number: pr.number, url: pr.url })
  return attachments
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

const AGENT_RANK = { 'needs-you': 2, working: 1 } as const

type RankedWorkspace = {
  workspace: TaskWorkspace
  rank: number
  index: number
}

type RepoTaskBucket = {
  byUrlScope?: Map<string, RankedWorkspace>
  byRepoWithoutUrl?: Map<string, RankedWorkspace>
  byRepoAny: Map<string, RankedWorkspace>
}

type LinearTaskBucket = {
  any: RankedWorkspace
  withoutWorkspace?: RankedWorkspace
  byWorkspace?: Map<string, RankedWorkspace>
}

type JiraTaskBucket = {
  withoutSite?: RankedWorkspace
  bySite?: Map<string, RankedWorkspace>
}

function isBetter(candidate: RankedWorkspace, current: RankedWorkspace | undefined): boolean {
  if (!current) {
    return true
  }
  return (
    candidate.rank > current.rank ||
    (candidate.rank === current.rank && candidate.index < current.index)
  )
}

function pickBetter(
  left: RankedWorkspace | undefined,
  right: RankedWorkspace | undefined
): RankedWorkspace | undefined {
  if (!left) {
    return right
  }
  if (!right) {
    return left
  }
  return isBetter(right, left) ? right : left
}

function putBest(map: Map<string, RankedWorkspace>, key: string, candidate: RankedWorkspace): void {
  if (isBetter(candidate, map.get(key))) {
    map.set(key, candidate)
  }
}

const noWorkspace = (): TaskWorkspace | null => null

/** Build an O(1)-per-row lookup for the best workspace working on each task. */
export function indexTaskWorkspaces(
  workspaces: readonly TaskWorkspace[],
  reposById?: ReadonlyMap<string, SourceRepo>,
  githubRepoSources?: Readonly<Record<string, GitHubRepoSources>>
): (item: TaskItem) => TaskWorkspace | null {
  if (workspaces.length === 0) {
    return noWorkspace
  }
  const projectKey = taskWorkspaceProjectLookup(reposById, githubRepoSources)
  const repoTasks = new Map<string, RepoTaskBucket>()
  const linearTasks = new Map<string, LinearTaskBucket>()
  const jiraTasks = new Map<string, JiraTaskBucket>()

  for (let index = 0; index < workspaces.length; index += 1) {
    const workspace = workspaces[index]!
    const ranked: RankedWorkspace = {
      workspace,
      rank: workspace.agent ? AGENT_RANK[workspace.agent] : 0,
      index
    }
    for (const attachment of workspace.attachments) {
      if (attachment.provider === 'github' || attachment.provider === 'gitlab') {
        const taskKey = `${attachment.provider}:${attachment.type}:${attachment.number}`
        let bucket = repoTasks.get(taskKey)
        if (!bucket) {
          bucket = { byRepoAny: new Map() }
          repoTasks.set(taskKey, bucket)
        }
        const repoId = taskRepoId(attachment.repoId ?? workspace.repoId, workspace.executionHost)
        const scope = repositoryUrlScope(attachment.provider, attachment)
        const project = projectKey(
          repoId,
          attachment.provider,
          attachment.type,
          scope,
          attachment.taskSourceContext?.providerIdentity,
          attachment.taskSourceContext?.projectId
        )
        putBest(bucket.byRepoAny, repoId, ranked)
        if (project) {
          putBest(bucket.byRepoAny, project.key, ranked)
          if (project.alternateKey) {
            putBest(bucket.byRepoAny, project.alternateKey, ranked)
          }
        }
        if (scope) {
          bucket.byUrlScope ??= new Map()
          putBest(bucket.byUrlScope, scope, ranked)
        } else {
          bucket.byRepoWithoutUrl ??= new Map()
          putBest(bucket.byRepoWithoutUrl, repoId, ranked)
          if (project) {
            putBest(bucket.byRepoWithoutUrl, project.alternateKey ?? project.key, ranked)
            if (attachment.provider === 'github' && project.alternateKey) {
              putBest(bucket.byRepoWithoutUrl, project.key, ranked)
            }
          }
        }
        continue
      }
      const key = attachment.identifier ?? attachment.linearIdentifier ?? attachment.jiraIdentifier
      if (key === undefined) {
        continue
      }
      const keyLower = key.toLowerCase()
      if (attachment.provider === 'linear') {
        let bucket = linearTasks.get(keyLower)
        if (!bucket) {
          bucket = { any: ranked }
          linearTasks.set(keyLower, bucket)
        } else if (isBetter(ranked, bucket.any)) {
          bucket.any = ranked
        }
        if (attachment.linearWorkspaceId) {
          bucket.byWorkspace ??= new Map()
          putBest(bucket.byWorkspace, attachment.linearWorkspaceId, ranked)
        } else if (isBetter(ranked, bucket.withoutWorkspace)) {
          bucket.withoutWorkspace = ranked
        }
        continue
      }
      if (attachment.provider === 'jira') {
        let bucket = jiraTasks.get(keyLower)
        if (!bucket) {
          bucket = {}
          jiraTasks.set(keyLower, bucket)
        }
        const site = getWorkspaceAttachmentUrlScope(attachment)
        if (site) {
          bucket.bySite ??= new Map()
          putBest(bucket.bySite, site, ranked)
        } else if (isBetter(ranked, bucket.withoutSite)) {
          bucket.withoutSite = ranked
        }
      }
    }
  }

  return (item: TaskItem): TaskWorkspace | null => {
    if (item.provider === 'github' || item.provider === 'gitlab') {
      const bucket = repoTasks.get(`${item.provider}:${item.source.type}:${item.source.number}`)
      if (!bucket) {
        return null
      }
      // The same number in another repository is another task: the page address decides, else the repository.
      const listedScope = repositoryUrlScope(item.provider, item.source)
      const byRepo = listedScope ? bucket.byRepoWithoutUrl : bucket.byRepoAny
      const exact = byRepo?.get(item.source.repoId)
      const project =
        byRepo && projectKey(item.source.repoId, item.provider, item.source.type, listedScope, item)
      const fallback = item.provider === 'github' ? byRepo : bucket.byRepoWithoutUrl
      let twin = project?.alternateKey
        ? pickBetter(byRepo?.get(project.alternateKey), fallback?.get(project.key))
        : project && byRepo?.get(project.key)
      if (project?.httpKey) {
        twin = pickBetter(twin, byRepo?.get(project.httpKey))
      }
      // Keep agent priority across a verified project, preferring the selected host on ties.
      const linked = twin && (!exact || twin.rank > exact.rank) ? twin : exact
      const best = listedScope ? pickBetter(bucket.byUrlScope?.get(listedScope), linked) : linked
      return best?.workspace ?? null
    }
    if (item.provider === 'linear') {
      const identifier = item.source.identifier?.toLowerCase()
      if (identifier === undefined) {
        return null
      }
      const bucket = linearTasks.get(identifier)
      if (!bucket) {
        return null
      }
      const { workspaceId } = item.source
      const best = workspaceId
        ? pickBetter(bucket.byWorkspace?.get(workspaceId), bucket.withoutWorkspace)
        : bucket.any
      return best?.workspace ?? null
    }
    if (item.provider === 'jira') {
      const key = item.source.key?.toLowerCase()
      if (key === undefined) {
        return null
      }
      const bucket = jiraTasks.get(key)
      if (!bucket) {
        return null
      }
      // Two sites can use the same key.
      const listedSite = urlScope(item.source.url)
      const best = listedSite
        ? pickBetter(bucket.bySite?.get(listedSite), bucket.withoutSite)
        : bucket.withoutSite
      return best?.workspace ?? null
    }
    return null
  }
}
