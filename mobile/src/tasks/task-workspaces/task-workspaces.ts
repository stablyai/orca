import {
  gitLabMountProject,
  repositoryUrlScope
} from '../../../../src/shared/work-items/task-repository-scope'
import { normalizeGitLabRemoteHost } from '../../../../src/shared/git/remotes/git-remote-host-alias'
import { hasGitHubIssueSourceChoice } from '../repositories/hosted-repo-selection'
import type { GitHubRepoSources } from '../mobile-tasks-provider-detail-types'
import {
  gitHubIssueRepository,
  matchesGitLabMount,
  listedGitHubIssueRepository,
  taskWorkspaceProjectLookup,
  type SourceRepo,
  urlScope
} from './task-workspace-project'
import { hostRepoId, taskRepoId } from '../repositories/twin-repo-ids'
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

// Within an agent state an exact link beats a verified identity, then a number alone.
const AGENT_RANK = { 'needs-you': 6, working: 3 } as const

type RankedWorkspace = {
  workspace: TaskWorkspace
  rank: number
  index: number
  numberOnly?: boolean
}

type WorkspaceMatch = RankedWorkspace | undefined

type RepoTaskBucket = {
  byUrlScope?: Map<string, RankedWorkspace>
  byRepoWithoutUrl?: Map<string, RankedWorkspace>
  byRepoAny: Map<string, RankedWorkspace>
  mounted?: Map<string, { scope: string; best?: RankedWorkspace } | null>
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

function isBetter(candidate: RankedWorkspace, current: WorkspaceMatch): boolean {
  return (
    !current ||
    candidate.rank > current.rank ||
    (candidate.rank === current.rank && candidate.index < current.index)
  )
}

function pickBetter(left: WorkspaceMatch, right: WorkspaceMatch) {
  return right && isBetter(right, left) ? right : left
}

function putBest(map: Map<string, RankedWorkspace>, key: string, candidate: RankedWorkspace): void {
  if (isBetter(candidate, map.get(key))) {
    map.set(key, candidate)
  }
}

// GitLab may resolve origin even when the checkout's primary remote names a different forge.
function gitLabIssueByRef(
  bucket: RepoTaskBucket,
  { repoId, projectRef }: Extract<TaskItem, { provider: 'gitlab' }>['source'],
  webOrigin?: string
) {
  const bare = bucket.byRepoWithoutUrl?.get(repoId)
  if (
    !projectRef ||
    typeof projectRef.host !== 'string' ||
    typeof projectRef.path !== 'string' ||
    (projectRef.subfolder !== undefined && typeof projectRef.subfolder !== 'string')
  ) {
    return bare
  }
  const project = [projectRef.subfolder, projectRef.path].filter(Boolean).join('/').toLowerCase()
  if (webOrigin) {
    return pickBetter(bucket.byRepoAny.get(`${repoId}\0${webOrigin}/${project}`), bare)
  }
  const path = `${normalizeGitLabRemoteHost(projectRef.host)}/${project}`
  const https = bucket.byRepoAny.get(`${repoId}\0https://${path}`)
  const http = bucket.byRepoAny.get(`${repoId}\0http://${path}`)
  return https && http ? bare : pickBetter(https ?? http, bare)
}

// A URL-less issue can only imply one GitLab origin and installation prefix.
function rememberMount(
  bucket: RepoTaskBucket,
  repoId: string,
  scope: string,
  ranked?: RankedWorkspace
) {
  const mounts = (bucket.mounted ??= new Map())
  const previous = mounts.get(repoId)
  if (previous === null || (previous && previous.scope !== scope)) {
    mounts.set(repoId, null)
  } else if (!previous || (ranked && isBetter(ranked, previous.best))) {
    mounts.set(repoId, { scope, best: ranked })
  }
}

function preferSelectedHost(selected: WorkspaceMatch, other: WorkspaceMatch, current = false) {
  if (current && selected && selected.workspace.agent === other?.workspace.agent) {
    return selected
  }
  return selected && (!other || selected.rank >= other.rank) ? selected : other
}

function workspaceForRepositoryTask(
  bucket: RepoTaskBucket,
  item: Extract<TaskItem, { provider: 'github' | 'gitlab' }>,
  page: string | null,
  projectKey: ReturnType<typeof taskWorkspaceProjectLookup>,
  reposById?: ReadonlyMap<string, SourceRepo>,
  githubRepoSources?: Readonly<Record<string, GitHubRepoSources>>
) {
  const id = item.source.repoId
  const byRepo = page ? bucket.byRepoWithoutUrl : bucket.byRepoAny
  const project = byRepo && projectKey(id, item.provider, item.source.type, page, item)
  const exact =
    !page && reposById && item.source.type === 'issue'
      ? sameRepoIssue(bucket, item, !!project, reposById, githubRepoSources)
      : byRepo?.get(id)
  const fallback = item.provider === 'github' ? byRepo : bucket.byRepoWithoutUrl
  let twin = project?.alternateKey
    ? pickBetter(byRepo?.get(project.alternateKey), fallback?.get(project.key))
    : project && byRepo?.get(project.key)
  if (project?.httpKey) {
    twin = pickBetter(twin, byRepo?.get(project.httpKey))
  }
  // A number alone can belong to either the fork or its upstream.
  const current =
    !!project &&
    item.source.type === 'issue' &&
    (item.provider === 'gitlab' || !hasGitHubIssueSourceChoice(githubRepoSources?.[id]))
  const linked = preferSelectedHost(exact, twin, current)
  if (page) {
    const best = pickBetter(bucket.byUrlScope?.get(page), linked)
    if (item.source.type !== 'issue') {
      return best?.workspace ?? null
    }
    const selected = bucket.byRepoAny.get(`${id}\0${page}`)
    const owner =
      item.provider === 'github'
        ? bucket.byRepoAny.get(`${id}\0${page.replace(/^https?:\/\//, '')}`)
        : undefined
    const local = preferSelectedHost(preferSelectedHost(selected, owner), exact)
    return preferSelectedHost(local, best, current)?.workspace ?? null
  }
  if (project && item.provider === 'gitlab' && !item.source.projectRef?.subfolder) {
    const mounted = !linked || linked.numberOnly ? bucket.mounted?.get(id)?.best : undefined
    return pickBetter(linked, mounted)?.workspace ?? null
  }
  return linked?.workspace ?? null
}

// Reuse a parsed scope only for the exact canonical spelling on this registration and provider.
function issuePageLookup(repos?: ReadonlyMap<string, SourceRepo>) {
  const pages = new Map<string, { provider: string; scope: string; mount?: string | null }>()
  return (
    repoId: string,
    provider: 'github' | 'gitlab',
    item: { type: string; number: number; url?: string }
  ): { scope: string | null; mount?: string | null } => {
    if (!item.url || item.type !== 'issue') {
      return { scope: repositoryUrlScope(provider, item) }
    }
    const previous = pages.get(repoId)
    const route = provider === 'github' ? '/issues/' : '/-/issues/'
    if (
      previous?.provider === provider &&
      item.number > 0 &&
      Number.isSafeInteger(item.number) &&
      item.url === previous.scope + route + item.number
    ) {
      return previous
    }
    const scope = repositoryUrlScope(provider, item)
    if (!scope) {
      return { scope }
    }
    if (previous?.provider === provider && previous.scope === scope) {
      return previous
    }
    const repo = provider === 'gitlab' && repos?.get(repoId)
    const page = { provider, scope, mount: repo ? gitLabMountProject(repo, scope) : undefined }
    pages.set(repoId, page)
    return page
  }
}

function sameRepoIssue(
  bucket: RepoTaskBucket,
  item: Extract<TaskItem, { provider: 'github' | 'gitlab' }>,
  knownProject: boolean,
  repos: ReadonlyMap<string, SourceRepo>,
  sources?: Readonly<Record<string, GitHubRepoSources>>
) {
  const { repoId } = item.source
  if (item.provider === 'gitlab' && (!knownProject || item.source.projectRef?.subfolder)) {
    const origin = knownProject ? repos.get(repoId)?.gitRemoteIdentity?.webOrigin : undefined
    return gitLabIssueByRef(bucket, item.source, origin)
  }
  if (knownProject) {
    return bucket.byRepoAny.get(repoId)
  }
  const owner =
    item.provider === 'github' &&
    !item.source.url &&
    listedGitHubIssueRepository(repos.get(repoId), sources?.[repoId], item)
  return pickBetter(
    owner ? bucket.byRepoAny.get(`${repoId}\0${owner}`) : undefined,
    bucket.byRepoWithoutUrl?.get(repoId)
  )
}

// Avoid re-encoding the host for each link to the same registration.
function workspaceRegistrationLookup() {
  const registrations = new Map<string, { host: ExecutionHostId; id: string }>()
  return (id: string, host?: ExecutionHostId) => {
    if (!host) {
      return id
    }
    const previous = registrations.get(id)
    if (previous?.host === host) {
      return previous.id
    }
    const selected = taskRepoId(id, host)
    registrations.set(id, { host, id: selected })
    return selected
  }
}

// The desktop picker uses the registration id until it knows the project.
function savedProjectId(attachment: WorkspaceAttachment, repoId: string) {
  const context = attachment.taskSourceContext
  const saved = context?.projectId
  const linked = attachment.type === 'issue' && (attachment.url || context?.providerIdentity)
  return linked && saved && saved === context?.repoId && saved === hostRepoId(repoId)
    ? undefined
    : saved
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

  const pageScope = issuePageLookup(reposById)
  const registeredId = workspaceRegistrationLookup()

  function indexTaskPage(
    bucket: RepoTaskBucket,
    repoId: string,
    page: string | null,
    attachment: WorkspaceAttachment,
    entry: RankedWorkspace,
    knownProject: boolean,
    mount?: string | null
  ) {
    if (!page || attachment.type !== 'issue') {
      let linked = entry
      if (attachment.provider === 'gitlab' && attachment.type === 'issue') {
        const verified = knownProject && attachment.taskSourceContext?.providerIdentity
        linked = verified ? { ...entry, rank: entry.rank + 1 } : { ...entry, numberOnly: true }
      }
      putBest(bucket.byRepoAny, repoId, linked)
      return linked
    }
    // Exact issue links break ties. Matching by project also requires a current registration.
    const ranked = { ...entry, rank: entry.rank + 2 }
    putBest(bucket.byRepoAny, `${repoId}\0${page}`, ranked)
    if (knownProject || !reposById) {
      const linked = knownProject ? ranked : entry
      putBest(bucket.byRepoAny, repoId, linked)
      return linked
    }
    if (mount !== undefined) {
      const context = attachment.taskSourceContext
      const verified =
        mount &&
        context &&
        matchesGitLabMount(context.providerIdentity, mount, page) &&
        projectKey(repoId, 'gitlab', 'issue', '', undefined, savedProjectId(attachment, repoId))
      const origin = mount === null && reposById.get(repoId)?.gitRemoteIdentity?.webOrigin
      const site = origin ? page.replace(/^https?:\/\/[^/]+/, origin) : page
      rememberMount(bucket, repoId, site, verified ? ranked : undefined)
      return verified ? ranked : entry
    }
    return entry
  }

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
        const repoId = registeredId(attachment.repoId ?? workspace.repoId, workspace.executionHost)
        const identity = attachment.taskSourceContext?.providerIdentity
        const { scope, mount } = pageScope(repoId, attachment.provider, attachment)
        const owner =
          scope === '' && attachment.type === 'issue' && attachment.provider === 'github'
            ? gitHubIssueRepository(identity)
            : undefined
        const project =
          mount === undefined &&
          projectKey(
            repoId,
            attachment.provider,
            attachment.type,
            scope,
            identity,
            savedProjectId(attachment, repoId),
            owner
          )
        const page = owner ?? scope
        const linked = indexTaskPage(bucket, repoId, page, attachment, ranked, !!project, mount)
        if (project) {
          putBest(bucket.byRepoAny, project.key, linked)
          if (project.alternateKey) {
            putBest(bucket.byRepoAny, project.alternateKey, linked)
          }
        }
        if (scope) {
          bucket.byUrlScope ??= new Map()
          putBest(bucket.byUrlScope, scope, linked)
        } else {
          bucket.byRepoWithoutUrl ??= new Map()
          if (!owner) {
            putBest(bucket.byRepoWithoutUrl, repoId, linked)
          }
          if (project) {
            putBest(bucket.byRepoWithoutUrl, project.alternateKey ?? project.key, linked)
            if (attachment.provider === 'github' && project.alternateKey) {
              putBest(bucket.byRepoWithoutUrl, project.key, linked)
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
      const { scope } = pageScope(item.source.repoId, item.provider, item.source)
      return workspaceForRepositoryTask(
        bucket,
        item,
        scope,
        projectKey,
        reposById,
        githubRepoSources
      )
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
