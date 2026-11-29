import { getWorkspaceAttachments } from '../../shared/workspace-attachments/workspace-attachments'
import {
  normalizeGitRemoteUrl,
  splitGitRemoteKey
} from '../../shared/git/remotes/git-remote-identity'
import { normalizeGitHubRemoteHost } from '../../shared/git/remotes/git-remote-host-alias'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import {
  matchesWorkspaceReferenceQuery,
  parseWorkspaceReferenceQuery,
  parseWorkspaceReferenceUrl,
  type WorkspaceReferenceQuery
} from '../../shared/workspace-attachments/workspace-reference-identity'

export type BotTaskReference = {
  url: string
  query: WorkspaceReferenceQuery
  attachment: WorkspaceAttachment
  issue: boolean
  label: string
  project?: { host: string; path: string }
}

export function botTaskReference(value: string): BotTaskReference {
  const query = parseWorkspaceReferenceQuery(value)
  if (query.kind === 'issue-key') {
    throw new Error('Use the full task URL so Orca can distinguish issues on different sites.')
  }
  const parsed = parseWorkspaceReferenceUrl(
    value,
    query.kind === 'issue-url' ? 'github' : undefined
  )
  const url = new URL(parsed.url!)
  const gitProject =
    /^(\/.+?)\/(?:-\/(?:issues|work_items|merge_requests)|issues|pulls?|pull-requests|pullrequest)\/\d+$/.exec(
      url.pathname
    )?.[1]
  return {
    url: url.href,
    query,
    attachment: parsed,
    issue: parsed.type === 'issue',
    label: parsed.identifier ?? `#${parsed.number}`,
    ...(gitProject && parsed.provider !== 'jira' && parsed.provider !== 'linear'
      ? { project: { host: url.host.toLowerCase(), path: gitProject.slice(1).toLowerCase() } }
      : {})
  }
}

type ItemLink = { kind: string; ref: string }

function linkedBotTaskReferences(links: readonly ItemLink[]): Map<string, BotTaskReference> {
  const linked = new Map<string, BotTaskReference>()
  for (const link of links) {
    if (link.kind !== 'url' && link.kind !== 'pr') {
      continue
    }
    try {
      const task = botTaskReference(link.ref)
      linked.set(JSON.stringify(task.query), task)
    } catch {
      // Items also link to documents, conversations and other material.
    }
  }
  return linked
}

export function itemLinksBotTaskReference(
  links: readonly ItemLink[],
  reference: BotTaskReference
): boolean {
  return linkedBotTaskReferences(links).has(JSON.stringify(reference.query))
}

export function selectBotTaskReference(
  supplied: string | undefined,
  links: readonly ItemLink[]
): BotTaskReference | undefined {
  const selected = supplied ? botTaskReference(supplied) : undefined
  const linked = linkedBotTaskReferences(links)
  if (selected && !linked.has(JSON.stringify(selected.query)) && linked.size) {
    throw new Error('The task URL does not match any task reference on this Item.')
  }
  if (selected) {
    return selected
  }
  const references = [...linked.values()]
  const issues = references.filter((ref) => ref.issue)
  const candidates = issues.length ? issues : references
  if (candidates.length > 1) {
    throw new Error(
      'This Item has competing task references. Select the task with --task-reference.'
    )
  }
  return candidates[0]
}

/** A Folder's reference can carry a repo hint from its directory; the URL owns the task identity. */
export function repoMatchesBotTaskProject(
  repo: Repo,
  project: NonNullable<BotTaskReference['project']>
): boolean {
  const target = `${project.host}/${project.path}`
  const upstream = repo.upstream
  if (
    upstream &&
    `${normalizeGitHubRemoteHost(upstream.host ?? 'github.com')}/${upstream.owner}/${upstream.repo}`.toLowerCase() ===
      target
  ) {
    return true
  }
  const remoteUrl = repo.gitRemoteIdentity?.remoteUrl
  if (!remoteUrl) {
    return false
  }
  if (/^https?:\/\//i.test(remoteUrl)) {
    const remote = URL.parse(remoteUrl)
    return (
      !!remote &&
      `${remote.host}${remote.pathname.replace(/\/+$/, '').replace(/\.git$/, '')}`.toLowerCase() ===
        target
    )
  }
  const sshRemote = splitGitRemoteKey(normalizeGitRemoteUrl(remoteUrl), normalizeGitHubRemoteHost)
  return !!sshRemote && `${sshRemote.host}/${sshRemote.tail}` === target
}

export function workspaceMatchesBotTask(
  row: Parameters<typeof getWorkspaceAttachments>[0],
  reference: BotTaskReference | undefined
): boolean {
  return (
    !!reference &&
    getWorkspaceAttachments(row).some((link) =>
      matchesWorkspaceReferenceQuery(link, reference.query)
    )
  )
}
