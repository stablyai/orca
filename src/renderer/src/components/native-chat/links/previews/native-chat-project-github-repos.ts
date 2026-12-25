import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore
} from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveRepoSlug } from '@/lib/workspace/catalog/repo-slug-index'
import {
  getRepoSlugCacheVersion,
  REPO_SLUG_FAILURE_TTL_MS,
  subscribeRepoSlugCache
} from '@/lib/workspace/catalog/repo-slug-cache'
import {
  githubReferenceRepo,
  type GitHubProjectReferences
} from '../../../../../../shared/github/markdown/github-reference-links'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'
import { resolveReferenceSource } from './native-chat-github-repo'

export const ProjectGitHubReposContext = createContext<GitHubProjectReferences | undefined>(
  undefined
)

async function issueSource(repo: Repo) {
  const origin = await resolveRepoSlug(repo)
  if (!origin || repo.issueSourcePreference === 'origin') {
    return origin
  }
  return resolveReferenceSource(repo, origin)
}

type Snapshot = {
  repos: readonly Repo[]
  version: number
  sources: string
  complete: boolean
}

export function useProjectGitHubRepos(isVisible: boolean) {
  const repos = useAppStoreKey('repos')
  const version = useSyncExternalStore(subscribeRepoSlugCache, getRepoSlugCacheVersion)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!isVisible) {
      return
    }
    let cancelled = false
    const projects = repos.filter((repo) => !repo.kind || repo.kind === 'git')
    void Promise.all(projects.map(issueSource)).then((keys) => {
      if (!cancelled) {
        const sources = [...new Set(keys.filter((key) => !!key))].sort().join('\n')
        setSnapshot({ repos, version, sources, complete: keys.every(Boolean) })
      }
    })
    return () => {
      cancelled = true
    }
  }, [repos, version, isVisible, attempt])

  // An old snapshot cannot establish uniqueness after a project or remote changes.
  const current = snapshot?.repos === repos && snapshot.version === version ? snapshot : undefined
  useEffect(() => {
    if (!isVisible || !current || current.complete) {
      return
    }
    const timer = setTimeout(() => setAttempt((n) => n + 1), REPO_SLUG_FAILURE_TTL_MS)
    return () => clearTimeout(timer)
  }, [isVisible, current])

  const sources = current?.sources
  const complete = current?.complete === true
  return useMemo(() => {
    if (!sources) {
      return undefined
    }
    return { repos: sources.split('\n').flatMap((key) => githubReferenceRepo(key) ?? []), complete }
  }, [sources, complete])
}

export function useChatGitHubReferences(isDocument: boolean) {
  const { githubRepo, referenceOwner } = useContext(NativeChatLinkPeekContext)
  const projects = useContext(ProjectGitHubReposContext)
  const projectGitHubRepos = useMemo(
    () => projects && { ...projects, owner: referenceOwner },
    [projects, referenceOwner]
  )
  if (!isDocument) {
    return {}
  }
  return {
    githubRepo: githubRepo?.referenceRepo,
    linkQualifiedGitHubReferences: githubRepo?.linkQualifiedGitHubReferences,
    projectGitHubRepos
  }
}
