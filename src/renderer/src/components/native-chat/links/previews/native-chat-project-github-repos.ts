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
  type GitHubRepoReference,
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
  chatSource?: GitHubRepoReference
  projects?: GitHubProjectReferences
  retain?: () => () => void
}>({})

type Snapshot = {
  repos: readonly Repo[]
  version: number
  chat: Repo | null
  chatSource?: GitHubRepoReference
  projects: GitHubProjectReferences
  settled: boolean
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
    let chatSource: GitHubRepoReference | undefined
    const answers = new Map<Repo, string | null | undefined>()
    let remaining = visible.length + 1
    let complete = true
    const candidates: GitHubRepoReference[] = []
    const receive = async (identity: string | null | undefined, target?: Repo) => {
      if (cancelled) {
        return
      }
      const repo = target ?? chat
      if (repo) {
        answers.set(repo, identity)
      }
      remaining -= 1
      complete = complete && identity !== undefined
      const host = githubHostFromIdentityKey(identity)
      const ref = identity && githubReferenceRepo(host ? identity.slice(host.length + 1) : identity)
      if (!target) {
        chatSource = ref && !host ? ref : undefined
      } else if (ref) {
        candidates.push({ ...ref, host })
      }
      const owner = chatSource?.owner ?? null
      // Only a confirmed owner match can be linked before the full list settles.
      if (remaining && (!owner || host || !ref || ref.owner !== owner)) {
        return
      }
      // A remote can change while a slower host answers. Recheck before relying on uniqueness.
      if (
        !remaining &&
        complete &&
        answers.size > 1 &&
        candidates.some((r) => !r.host && r.owner !== owner)
      ) {
        const same = await Promise.all(
          Array.from(
            answers,
            async ([project, key]) => (await verifiedProjectSource(project, true)) === key
          )
        )
        if (cancelled) {
          return
        }
        if (same.includes(false)) {
          setSnapshot({
            repos,
            chat,
            version,
            projects: { repos: [], complete: false },
            settled: true
          })
          return
        }
      }
      const projects = { repos: candidates.slice(), owner, complete: !remaining && complete }
      setSnapshot({ repos, chat, version, chatSource, projects, settled: remaining === 0 })
    }
    void (chat ? verifiedProjectSource(chat) : Promise.resolve(null)).then((key) => receive(key))
    for (const repo of visible) {
      void verifiedProjectSource(repo).then((key) => receive(key, repo))
    }
    return () => {
      cancelled = true
    }
  }, [repos, chat, visible, version, active, attempt])

  // An old snapshot cannot establish uniqueness after a project or remote changes.
  const current =
    active && snapshot?.repos === repos && snapshot.chat === chat && snapshot.version === version
      ? snapshot
      : undefined
  useEffect(() => {
    if (!current?.settled) {
      return
    }
    const delay = current.projects.complete ? ISSUE_SOURCE_TTL_MS : REPO_SLUG_FAILURE_TTL_MS
    const timer = setTimeout(() => {
      setSnapshot(undefined)
      setAttempt((n) => n + 1)
    }, delay)
    return () => clearTimeout(timer)
  }, [current])
  const projects = current?.projects
  const chatSource = current?.chatSource
  return useMemo(() => ({ projects, chatSource, retain }), [projects, chatSource, retain])
}

const PROJECT_REFERENCE = /[a-zA-Z0-9_.-]#[1-9]/

export function useChatGitHubReferences(isDocument: boolean, content: string) {
  const { githubRepo } = useContext(NativeChatLinkPeekContext)
  const { projects, chatSource, retain } = useContext(ProjectGitHubReposContext)
  const wantsProjects = isDocument && PROJECT_REFERENCE.test(content)
  useEffect(() => (wantsProjects ? retain?.() : undefined), [wantsProjects, retain])
  if (!isDocument) {
    return {}
  }
  return {
    githubRepo: githubRepo?.referenceRepo && (chatSource ?? githubRepo.referenceRepo),
    linkQualifiedGitHubReferences: githubRepo?.linkQualifiedGitHubReferences,
    projectGitHubRepos: wantsProjects ? projects : undefined
  }
}
