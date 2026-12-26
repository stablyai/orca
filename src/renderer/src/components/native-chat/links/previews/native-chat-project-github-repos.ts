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
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { FILE_LINK_CONTEXT_INPUT_KEYS } from '../actions/native-chat-file-link-context'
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
import {
  createNativeChatRepoSelector,
  verifiedProjectSource,
  ISSUE_SOURCE_TTL_MS
} from './native-chat-github-repo'

export const ProjectGitHubReposContext = createContext<{
  projects?: GitHubProjectReferences
  retain?: () => () => void
}>({})

type Snapshot = {
  repos: readonly Repo[]
  version: number
  sources: string
  chat: Repo | null
  owner: string | null
  complete: boolean
}

export function useProjectGitHubRepos(isVisible: boolean, worktreeId?: string) {
  const [readers, setReaders] = useState(0)
  const retain = useCallback(() => {
    setReaders((n) => n + 1)
    return () => setReaders((n) => n - 1)
  }, [])
  const active = isVisible && readers > 0
  const selectChat = useMemo(() => createNativeChatRepoSelector(worktreeId), [worktreeId])
  const chat = useAppStoreFieldsWhen(active, FILE_LINK_CONTEXT_INPUT_KEYS, selectChat, null)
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
    void Promise.all([
      chat ? verifiedProjectSource(chat) : null,
      Promise.all(visible.map(verifiedProjectSource))
    ]).then(([source, keys]) => {
      if (!cancelled) {
        const owner = githubReferenceRepo(source ?? null)?.owner ?? null
        const complete = source !== undefined && keys.every((key) => key !== undefined)
        const sources = [...new Set(keys.filter(Boolean))].sort().join('\n')
        setSnapshot({ repos, chat, version, owner, sources, complete })
      }
    })
    return () => {
      cancelled = true
    }
  }, [repos, chat, visible, version, active, attempt])

  // An old snapshot cannot establish uniqueness after a project or remote changes.
  const current =
    snapshot?.repos === repos && snapshot.chat === chat && snapshot.version === version
      ? snapshot
      : undefined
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
  const owner = current?.owner ?? null
  return useMemo(() => {
    if (!sources) {
      return { retain }
    }
    const candidates = sources.split('\n').flatMap((key) => {
      const host = githubHostFromIdentityKey(key)
      const ref = githubReferenceRepo(host ? key.slice(host.length + 1) : key)
      return ref ? [{ ...ref, host }] : []
    })
    return { projects: { repos: candidates, complete, owner }, retain }
  }, [sources, complete, owner, retain])
}

const PROJECT_REFERENCE = /[a-zA-Z0-9_.-]#[1-9]/

export function useChatGitHubReferences(isDocument: boolean, content: string) {
  const { githubRepo } = useContext(NativeChatLinkPeekContext)
  const { projects, retain } = useContext(ProjectGitHubReposContext)
  const wantsProjects = isDocument && PROJECT_REFERENCE.test(content)
  useEffect(() => (wantsProjects ? retain?.() : undefined), [wantsProjects, retain])
  if (!isDocument) {
    return {}
  }
  return {
    githubRepo: githubRepo?.referenceRepo,
    linkQualifiedGitHubReferences: githubRepo?.linkQualifiedGitHubReferences,
    projectGitHubRepos: wantsProjects ? projects : undefined
  }
}
