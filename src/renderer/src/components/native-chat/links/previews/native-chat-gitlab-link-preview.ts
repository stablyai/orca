import { useMemo } from 'react'
import { lookupGitLabWorkItemByPathForSource } from '@/lib/work-items/gitlab/gitlab-work-item-source-lookup'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { normalizeGitRemoteUrl } from '../../../../../../shared/git/remotes/git-remote-identity'
import type { HostAuthorityKey } from '../../../../../../shared/execution-host/host-authority'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { GitLabWorkItem } from '../../../../../../shared/gitlab/gitlab-types'
import type { parseGitLabIssueOrMRLink } from '../../../../../../shared/new-workspace/gitlab-links'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { buildTaskSourceContextFromRepo } from '../../../../../../shared/work-items/task-source-context'
import type { PeekLookup } from './NativeChatGitHubLinkPeek'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'
import {
  githubPreviewRepoIdentity,
  githubPreviewRouteCandidates
} from './native-chat-github-route-repo'

export type GitLabLink = NonNullable<ReturnType<typeof parseGitLabIssueOrMRLink>>

const previews = createHoverPreviewCache<GitHubWorkItem>({ freshMs: 60_000, maxEntries: 200 })

/** The hosts a repo's remote names; a web address with a port is only that port's server. */
function remoteHosts(repo: Repo): string[] {
  const url = repo.gitRemoteIdentity?.remoteUrl
  if (!url) {
    return []
  }
  if (/^https?:/i.test(url)) {
    try {
      return [new URL(url).host.toLowerCase()]
    } catch {
      return []
    }
  }
  const host = normalizeGitRemoteUrl(url)?.split('/')[0]
  return host ? [host.toLowerCase()] : []
}

/** The repo on the chat's host whose GitLab sign-in may read the link: the linked project's own clone,
 *  else one on the same GitLab server. Null for a server no repo there uses, which is never asked. */
export function findGitLabPreviewRepo(
  repos: readonly Repo[],
  authority: HostAuthorityKey,
  link: GitLabLink
): Repo | null {
  const host = link.slug.host.toLowerCase()
  const onHost = githubPreviewRouteCandidates(repos, authority).filter((repo) =>
    remoteHosts(repo).includes(host)
  )
  const project = link.slug.path.toLowerCase()
  return (
    onHost.find((repo) =>
      normalizeGitRemoteUrl(repo.gitRemoteIdentity?.remoteUrl ?? '')
        ?.toLowerCase()
        .endsWith(`/${project}`)
    ) ??
    onHost[0] ??
    null
  )
}

const STATES: Record<GitLabWorkItem['state'], GitHubWorkItem['state']> = {
  opened: 'open',
  // GitLab locks a merge request only while it is merging it.
  locked: 'open',
  draft: 'draft',
  merged: 'merged',
  closed: 'closed'
}

/** A GitLab item in the fields the link card and pill draw. */
function toCardItem(item: GitLabWorkItem): GitHubWorkItem {
  return {
    id: item.id,
    type: item.type === 'mr' ? 'pr' : 'issue',
    number: item.number,
    title: item.title,
    state: STATES[item.state],
    url: item.url,
    labels: item.labels,
    updatedAt: item.updatedAt,
    author: item.author,
    ...(item.checksSummary && item.checksSummary.state !== 'none'
      ? { checksSummary: item.checksSummary, checksStatus: item.checksSummary.state }
      : {}),
    repoId: item.repoId
  }
}

function gitLabPeekLookup(repo: Repo, link: GitLabLink): PeekLookup {
  const { host, path } = link.slug
  const key = `gitlab:${githubPreviewRepoIdentity(repo)}:${host}/${path}:${link.type}:${link.number}`
  return {
    key,
    read: () => previews.read(key),
    subscribe: (listener) => previews.subscribe(key, listener),
    load: () =>
      previews.load(key, async () => {
        const item = await lookupGitLabWorkItemByPathForSource({
          repoPath: repo.path,
          repoId: repo.id,
          sourceContext: buildTaskSourceContextFromRepo({
            provider: 'gitlab',
            projectId: repo.id,
            repo
          }),
          host,
          path,
          iid: link.number,
          type: link.type,
          preview: true
        })
        return item && toCardItem(item)
      })
  }
}

export function useGitLabPeekLookup(
  authority: HostAuthorityKey | null,
  link: GitLabLink | null
): PeekLookup | null {
  const repo = useAppStoreKey('repos', (repos) =>
    authority && link ? findGitLabPreviewRepo(repos, authority, link) : null
  )
  return useMemo(() => (repo && link ? gitLabPeekLookup(repo, link) : null), [repo, link])
}
