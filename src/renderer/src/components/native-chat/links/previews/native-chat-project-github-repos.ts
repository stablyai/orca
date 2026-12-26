import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore
} from 'react'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import { isGitRepoKind } from '#shared/repository/repo-kind'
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
} from '#shared/github/markdown/github-reference-links'
import type { Repo } from '#shared/repository/repo-types'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'
import { resolveReferenceSource, ISSUE_SOURCE_TTL_MS } from './native-chat-github-repo'

export const ProjectGitHubReposContext = createContext<{
  projects?: GitHubProjectReferences
  retain?: () => () => void
}>({})

async function issueSource(repo: Repo) {
  const origin = await resolveRepoSlug(repo)
  if (origin && repo.issueSourcePreference === 'origin') {
    return origin
  }
  // The verified issue-source RPC distinguishes a missing remote (null) from a failed lookup.
  return resolveReferenceSource(repo, origin)
}

type Snapshot = {
  repos: readonly Repo[]
  version: number
  sources: string
  complete: boolean
}

export function useProjectGitHubRepos(isVisible: boolean) {
  const [readers, setReaders] = useState(0)
  const retain = useCallback(() => {
    setReaders((n) => n + 1)
    return () => setReaders((n) => n - 1)
  }, [])
  const active = isVisible && readers > 0
  const repos = useAppStoreKey('repos')
  const version = useSyncExternalStore(subscribeRepoSlugCache, getRepoSlugCacheVersion)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!active) {
      setSnapshot(undefined)
      return
    }
    let cancelled = false
    const projects = repos.filter((repo) => isGitRepoKind(repo) && !isRepoHiddenFromProjects(repo))
    void Promise.all(projects.map(issueSource)).then((keys) => {
      if (!cancelled) {
        const sources = [...new Set(keys.filter((key) => !!key))].sort().join('\n')
        setSnapshot({ repos, version, sources, complete: keys.every((key) => key !== undefined) })
      }
    })
    return () => {
      cancelled = true
    }
  }, [repos, version, active, attempt])

  // An old snapshot cannot establish uniqueness after a project or remote changes.
  const current = snapshot?.repos === repos && snapshot.version === version ? snapshot : undefined
  useEffect(() => {
    if (!active || !current) {
      return
    }
    const delay = current.complete ? ISSUE_SOURCE_TTL_MS : REPO_SLUG_FAILURE_TTL_MS
    const timer = setTimeout(() => setAttempt((n) => n + 1), delay)
    return () => clearTimeout(timer)
  }, [active, current])

  const sources = active ? current?.sources : undefined
  const complete = current?.complete === true
  const projects = useMemo(() => {
    if (!sources) {
      return undefined
    }
    return { repos: sources.split('\n').flatMap((key) => githubReferenceRepo(key) ?? []), complete }
  }, [sources, complete])
  return useMemo(() => ({ projects, retain }), [projects, retain])
}

const PROJECT_REFERENCE = /[a-zA-Z0-9_.-]#[1-9]/

export function useChatGitHubReferences(isDocument: boolean, content: string) {
  const { githubRepo, referenceOwner } = useContext(NativeChatLinkPeekContext)
  const { projects, retain } = useContext(ProjectGitHubReposContext)
  const wantsProjects = isDocument && PROJECT_REFERENCE.test(content)
  useEffect(() => (wantsProjects ? retain?.() : undefined), [wantsProjects, retain])
  const projectGitHubRepos = useMemo(
    () => (wantsProjects && projects ? { ...projects, owner: referenceOwner } : undefined),
    [wantsProjects, projects, referenceOwner]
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
