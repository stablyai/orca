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
import { githubHostFromIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { Repo } from '#shared/repository/repo-types'
import { NativeChatLinkPeekContext } from './native-chat-link-peek-context'
import { resolveReferenceSource, ISSUE_SOURCE_TTL_MS } from './native-chat-github-repo'

export const ProjectGitHubReposContext = createContext<{
  projects?: GitHubProjectReferences
  owners?: ReadonlyMap<Repo, string>
  retain?: () => () => void
}>({})

async function issueSource(repo: Repo) {
  const origin = await resolveRepoSlug(repo)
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
  const visible = useMemo(
    () => repos.filter((repo) => isGitRepoKind(repo) && !isRepoHiddenFromProjects(repo)),
    [repos]
  )
  const version = useSyncExternalStore(subscribeRepoSlugCache, getRepoSlugCacheVersion)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!active) {
      setSnapshot(undefined)
      return
    }
    let cancelled = false
    void Promise.all(visible.map(issueSource)).then((keys) => {
      if (!cancelled) {
        const sources = keys.join('\n')
        setSnapshot({ repos, version, sources, complete: keys.every((key) => key !== undefined) })
      }
    })
    return () => {
      cancelled = true
    }
  }, [repos, visible, version, active, attempt])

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
  return useMemo(() => {
    if (!sources) {
      return { retain }
    }
    const owners = new Map<Repo, string>()
    const candidates = sources.split('\n').flatMap((key, index) => {
      const host = githubHostFromIdentityKey(key)
      const ref = githubReferenceRepo(host ? key.slice(host.length + 1) : key)
      if (!ref) {
        return []
      }
      if (!host) {
        owners.set(visible[index], ref.owner)
      }
      return [{ ...ref, host }]
    })
    return { projects: { repos: candidates, complete }, owners, retain }
  }, [sources, complete, visible, retain])
}

const PROJECT_REFERENCE = /[a-zA-Z0-9_.-]#[1-9]/

export function useChatGitHubReferences(isDocument: boolean, content: string) {
  const { githubRepo } = useContext(NativeChatLinkPeekContext)
  const { projects, owners, retain } = useContext(ProjectGitHubReposContext)
  const referenceOwner = githubRepo ? (owners?.get(githubRepo.repo) ?? null) : null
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
