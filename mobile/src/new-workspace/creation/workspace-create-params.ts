import type { GitLabProjectRef } from '../../../../src/shared/gitlab/gitlab-types'
import {
  getTaskRepoProjectKey,
  type TaskRepo
} from '../../../../src/shared/work-items/task-repo-selection'
import { buildTaskSourceContextFromRepo } from '../../../../src/shared/work-items/task-source-context'
import { getGitHubIssueUrlRepository } from '../../../../src/shared/worktree/github-issue-repository'
import type { TaskProviderIdentity } from '../../../../src/shared/work-items/task-provider-identity'
import { mountedGitLabIssueIdentity } from '../../../../src/shared/work-items/task-repository-scope'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import type {
  CreateSparseCheckoutRequest as WorkspaceCreateSparseCheckout,
  SetupDecision as WorkspaceCreateSetupDecision
} from '../../../../src/shared/worktree/create-types'
import type { GitPushTarget as WorkspaceCreateGitPushTarget } from '../../../../src/shared/worktree/types'
import type { RpcSendParams } from '../../../../src/shared/rpc-contract/rpc-send-params'
import {
  buildGitLabWorkspaceSource,
  buildJiraWorkspaceSource,
  getWorkspaceSourceName
} from '../../../../src/shared/new-workspace/workspace-source'
import {
  applyJiraIssueKeyCasing,
  resolveWorkspaceCreateName
} from '../../../../src/shared/workspace/naming/workspace-name'
import type { JiraIssueKeyCasing } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import { hostRepoId } from '../../tasks/repositories/twin-repo-ids'
import type { WorkspaceAgentChoice } from './workspace-agent-selection'

type WorkspaceCreateGitHubItem = {
  provider: 'github'
  source: {
    type: 'issue' | 'pr'
    repoId: string
    number: number
    title: string
    url: string
  }
}

type WorkspaceCreateGitLabItem = {
  provider: 'gitlab'
  source: {
    type: 'issue' | 'mr'
    projectRef?: GitLabProjectRef
    repoId: string
    number: number
    title: string
    url: string
  }
}

type WorkspaceCreateGiteaItem = {
  provider: 'gitea'
  source: {
    type: 'issue' | 'pr'
    repoId: string
    number: number
    title: string
    url: string
  }
}

type WorkspaceCreateLinearItem = {
  provider: 'linear'
  source: {
    identifier: string
    title: string
    url: string
    workspaceId?: string
    organizationUrlKey?: string
  }
}

type WorkspaceCreateJiraItem = {
  provider: 'jira'
  source: {
    key: string
    title: string
    url: string
  }
}

export type WorkspaceCreateTaskItem =
  | WorkspaceCreateGitHubItem
  | WorkspaceCreateGitLabItem
  | WorkspaceCreateGiteaItem
  | WorkspaceCreateLinearItem
  | WorkspaceCreateJiraItem

export type WorkspaceCreateParams = RpcSendParams<'worktree.create'>
export type RepoChoices = Pick<WorkspaceCreateParams, 'selectedGitMemberIds' | 'memberBaseBranches'>

// Send agent ids so the host applies launch flags and quoting; legacy create retains them while agent.launch strips them to choose a surface.
export function startupAgentCreateFields(agentId: TuiAgent | undefined): {
  startupAgent?: TuiAgent
  createdWithAgent?: TuiAgent
} {
  if (!agentId) {
    return {}
  }
  return { startupAgent: agentId, createdWithAgent: agentId }
}

function issueSourceContext(target: TaskRepo, providerIdentity: TaskProviderIdentity) {
  const id = hostRepoId(target.id)
  // The receiving server knows its own registration as local.
  const repo = {
    ...target,
    id,
    executionHostId: target.executionHostId?.startsWith('runtime:')
      ? undefined
      : target.executionHostId
  }
  return buildTaskSourceContextFromRepo({
    provider: providerIdentity.provider,
    repo,
    projectId: getTaskRepoProjectKey(repo),
    projectHostSetupId: id,
    providerIdentity
  })
}

function gitLabIssueSource(source: WorkspaceCreateGitLabItem['source'], target: TaskRepo) {
  const identity = mountedGitLabIssueIdentity(target, source)
  return identity ? { linkedTaskSourceContext: issueSourceContext(target, identity) } : {}
}

// Keep the issue source separate from the URL that overrides GitHub requests on the host.
function gitHubIssueSource(
  { number, url }: WorkspaceCreateGitHubItem['source'],
  target: TaskRepo
): Pick<WorkspaceCreateParams, 'linkedIssue' | 'linkedItems'> {
  const slug = getGitHubIssueUrlRepository(url, number)
  const taskSourceContext = slug && issueSourceContext(target, { provider: 'github', ...slug })
  return taskSourceContext
    ? {
        linkedIssue: number,
        linkedItems: [{ provider: 'github', type: 'issue', number, taskSourceContext }]
      }
    : { linkedIssue: number }
}

export function buildTaskWorkspaceCreateParams(args: {
  item: WorkspaceCreateTaskItem
  targetRepo: TaskRepo
  setupDecision: WorkspaceCreateSetupDecision
  agent?: WorkspaceAgentChoice
  workspaceName?: string
  note?: string
  baseBranch?: string
  compareBaseRef?: string
  branchNameOverride?: string
  pushTarget?: WorkspaceCreateGitPushTarget
  sparseCheckout?: WorkspaceCreateSparseCheckout
  nameIsAutoManaged?: boolean
  jiraIssueKeyCasing?: JiraIssueKeyCasing
}): WorkspaceCreateParams {
  const {
    item,
    targetRepo,
    setupDecision,
    agent,
    workspaceName,
    note,
    baseBranch,
    compareBaseRef,
    branchNameOverride,
    pushTarget,
    sparseCheckout,
    nameIsAutoManaged = true
  } = args
  const shouldLaunchAgent = agent !== 'blank'
  const createdWithAgent = shouldLaunchAgent ? (agent as TuiAgent) : undefined
  const comment = note?.trim()
  // Retain provenance so the host distinguishes deliberate names from generated titles.
  const sourceName =
    item.provider === 'linear'
      ? getWorkspaceSourceName({
          provider: 'linear',
          type: 'issue',
          number: 0,
          title: item.source.title,
          url: item.source.url,
          linearIdentifier: item.source.identifier
        })
      : item.provider === 'jira'
        ? getWorkspaceSourceName(buildJiraWorkspaceSource(item.source))
        : getWorkspaceSourceName({ provider: item.provider, ...item.source })
  const displayName = nameIsAutoManaged
    ? { displayName: sourceName.displayName, displayNameKind: 'generated' as const }
    : workspaceName?.trim()
      ? { displayName: workspaceName, displayNameKind: 'user' as const }
      : {}
  const common = {
    setupDecision,
    activate: true,
    ...(shouldLaunchAgent ? { startupDraft: item.source.url } : {}),
    ...(createdWithAgent ? { createdWithAgent } : {}),
    ...(baseBranch ? { baseBranch } : {}),
    ...(compareBaseRef ? { compareBaseRef } : {}),
    ...(branchNameOverride ? { branchNameOverride } : {}),
    ...(pushTarget ? { pushTarget } : {}),
    ...(sparseCheckout ? { sparseCheckout } : {}),
    ...(comment ? { comment } : {})
  }

  if (item.provider === 'github') {
    const fallback = `${item.source.type}-${item.source.number}`
    return {
      repo: `id:${item.source.repoId}`,
      name: resolveWorkspaceCreateName({ draft: workspaceName, fallback }),
      ...displayName,
      ...common,
      ...(item.source.type === 'issue'
        ? gitHubIssueSource(item.source, targetRepo)
        : { linkedPR: item.source.number })
    }
  }

  if (item.provider === 'gitlab') {
    const { type, number, title, url, repoId } = item.source
    const fallback = `${type}-${number}`
    return {
      repo: `id:${repoId}`,
      name: resolveWorkspaceCreateName({ draft: workspaceName, fallback }),
      ...displayName,
      ...common,
      ...(type === 'issue' ? { linkedGitLabIssue: number } : { linkedGitLabMR: number }),
      // The number alone names no project. Hosts reject an item with a blank title or URL.
      ...(type === 'issue' && title.trim() && url?.trim()
        ? {
            ...gitLabIssueSource(item.source, targetRepo),
            linkedWorkItem: buildGitLabWorkspaceSource({
              type,
              number,
              title,
              url,
              repoId: hostRepoId(repoId)
            })
          }
        : {})
    }
  }

  // As the desktop Gitea page: linked as the work item; a PR does not check out its head branch.
  if (item.provider === 'gitea') {
    const { type, repoId, number, title, url } = item.source
    return {
      repo: `id:${repoId}`,
      name: resolveWorkspaceCreateName({ draft: workspaceName, fallback: `${type}-${number}` }),
      ...displayName,
      linkedWorkItem: { provider: 'gitea', type, number, title, url, repoId },
      ...common
    }
  }

  if (item.provider === 'jira') {
    const { key } = item.source
    return {
      repo: `id:${targetRepo.id}`,
      name: resolveWorkspaceCreateName({
        draft: workspaceName,
        fallback: applyJiraIssueKeyCasing(key.toLowerCase(), key, args.jiraIssueKeyCasing)
      }),
      ...displayName,
      linkedWorkItem: buildJiraWorkspaceSource(item.source),
      ...common
    }
  }

  return {
    repo: `id:${targetRepo.id}`,
    name: resolveWorkspaceCreateName({
      draft: workspaceName,
      fallback: item.source.identifier.toLowerCase()
    }),
    ...displayName,
    linkedLinearIssue: item.source.identifier,
    ...(item.source.workspaceId ? { linkedLinearIssueWorkspaceId: item.source.workspaceId } : {}),
    ...(item.source.organizationUrlKey
      ? { linkedLinearIssueOrganizationUrlKey: item.source.organizationUrlKey }
      : {}),
    ...common
  }
}
