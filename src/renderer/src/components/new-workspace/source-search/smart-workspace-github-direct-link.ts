import type React from 'react'
import { parseGitHubIssueOrPRLink } from '../../../../../shared/github/repositories/links'
import {
  lookupGitHubWorkItemByOwnerRepoForSource,
  lookupGitHubWorkItemForSource
} from '@/lib/work-items/github/github-work-item-source-lookup'
import { lookupSmartGitHubSubmitItem } from '@/lib/work-items/github/smart-github-submit'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'
import {
  buildTaskSourceContextFromRepo,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import type {
  CrossRepoPrompt,
  RepoBackedSearchTarget,
  RepoOption
} from '../name-field/smart-workspace-name-field-model'
import {
  findMatchingRepoForSlug,
  getRepoSlugCached,
  sameSlug,
  selectedRepoUpstreamMatchesSlug
} from './smart-workspace-repo-slug'

type DirectLink = NonNullable<ReturnType<typeof parseGitHubIssueOrPRLink>>

/** A PR's start point is fetched by number alone, so the checkout's own PR source must be the link's repository. */
async function lookupPrInCheckoutSource({
  directLink,
  selectedRepo,
  githubSourceContext,
  wake
}: {
  directLink: DirectLink
  selectedRepo: RepoOption
  githubSourceContext: TaskSourceContext | null
  wake: boolean
}): Promise<GitHubWorkItem | null> {
  const item = await lookupGitHubWorkItemForSource({
    repoPath: selectedRepo.path,
    repoId: selectedRepo.id,
    sourceContext: githubSourceContext,
    number: directLink.number,
    type: 'pr',
    wakeWslDistro: wake
  }).catch(() => null)
  const found = item && parseGitHubIssueOrPRLink(item.url)
  return found && sameSlug(found.slug, directLink.slug) ? item : null
}

export async function resolveSmartWorkspaceGithubDirectLink({
  directLink,
  crossRepoSwitchTarget,
  repoBackedSearchTargets,
  selectedRepo,
  githubSourceContext,
  repos,
  repoSlugCache,
  handledCrossRepoUrlRef,
  query,
  wake
}: {
  directLink: DirectLink
  crossRepoSwitchTarget: 'project' | 'task-source'
  repoBackedSearchTargets: readonly RepoBackedSearchTarget[]
  selectedRepo: RepoOption | null
  githubSourceContext: TaskSourceContext | null
  repos: readonly RepoOption[]
  repoSlugCache: Map<string, DirectLink['slug']>
  handledCrossRepoUrlRef: React.RefObject<string | null>
  query: string
  /** The link's first resolve is the user's paste and may start a stopped WSL distro; a re-run of a settled one may not. */
  wake: boolean
}): Promise<{ items: GitHubWorkItem[]; prompt: CrossRepoPrompt | null }> {
  if (crossRepoSwitchTarget === 'task-source') {
    const matchingTarget = await findMatchingRepoForSlug(
      repoBackedSearchTargets.map((target) => ({
        repo: target.repo,
        sourceContext: target.githubSourceContext
      })),
      directLink,
      repoSlugCache
    )
    if (!matchingTarget) {
      return { items: [], prompt: null }
    }
    const item = await lookupGitHubWorkItemByOwnerRepoForSource({
      repoPath: matchingTarget.repo.path,
      repoId: matchingTarget.repo.id,
      sourceContext: matchingTarget.sourceContext,
      owner: directLink.slug.owner,
      repo: directLink.slug.repo,
      ...(directLink.slug.host ? { host: directLink.slug.host } : {}),
      number: directLink.number,
      type: directLink.type,
      wakeWslDistro: wake
    })
    // Why: transient GHES slug failures must remain retryable.
    handledCrossRepoUrlRef.current = query
    return {
      items: item ? [{ ...item, repoId: matchingTarget.repo.id } as GitHubWorkItem] : [],
      prompt: null
    }
  }
  if (!selectedRepo?.path) {
    return { items: [], prompt: null }
  }
  const selectedSlug = await getRepoSlugCached(selectedRepo, githubSourceContext, repoSlugCache, {
    wake
  })
  const ownLink = !selectedSlug || sameSlug(selectedSlug, directLink.slug)
  const parentLink =
    !ownLink &&
    (await selectedRepoUpstreamMatchesSlug(
      selectedRepo,
      selectedSlug,
      directLink.slug,
      githubSourceContext,
      { wake }
    ))
  if (parentLink && directLink.type === 'pr') {
    const item = await lookupPrInCheckoutSource({
      directLink,
      selectedRepo,
      githubSourceContext,
      wake
    })
    if (item) {
      handledCrossRepoUrlRef.current = query
      return { items: [item], prompt: null }
    }
  } else if (ownLink || parentLink) {
    const item = await lookupSmartGitHubSubmitItem({
      repoPath: selectedRepo.path,
      repoId: selectedRepo.id,
      sourceContext: githubSourceContext,
      intent: {
        kind: 'link',
        owner: directLink.slug.owner,
        repo: directLink.slug.repo,
        ...(directLink.slug.host ? { host: directLink.slug.host } : {}),
        number: directLink.number,
        type: directLink.type
      },
      wakeWslDistro: wake,
      workItem: lookupGitHubWorkItemForSource,
      workItemByOwnerRepo: lookupGitHubWorkItemByOwnerRepoForSource
    })
    // Why: a repo without a GitHub origin (e.g. upstream-only) has no slug, so a miss may be cross-repo.
    if (item || selectedSlug) {
      handledCrossRepoUrlRef.current = query
      return { items: item ? [item] : [], prompt: null }
    }
  }
  const matchingTarget = await findMatchingRepoForSlug(
    repos.map((repo) => ({
      repo,
      sourceContext: buildTaskSourceContextFromRepo({
        provider: 'github',
        projectId: repo.id,
        repo
      })
    })),
    directLink,
    repoSlugCache
  )
  return {
    items: [],
    prompt: { link: directLink, matchingRepo: matchingTarget?.repo ?? null }
  }
}
