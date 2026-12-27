import { useEffect, useState } from 'react'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Repo } from '#shared/repository/repo-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

/** The selected repo's GitHub identity, or null until its own host has answered. */
export function useSelectedRepoSlug({
  repoId,
  contextKey,
  selectedRepo,
  isGit,
  target
}: {
  repoId: string
  /** The host and repo a slug belongs to. */
  contextKey: string | null
  selectedRepo: Repo | undefined
  isGit: boolean
  target: RuntimeClientTarget | null
}): GitHubRepositoryIdentity | null {
  const [answer, setAnswer] = useState<{
    contextKey: string | null
    slug: GitHubRepositoryIdentity | null
  } | null>(null)

  useEffect(() => {
    if (!selectedRepo?.path || !isGit || !target) {
      setAnswer(null)
      return
    }
    let cancelled = false
    const slugRequest =
      target.kind === 'environment'
        ? callRuntimeRpc(target, 'github.repoSlug', { repo: repoId }, { timeoutMs: 30_000 })
        : // Opening the composer is not a user act on the repo's WSL distro.
          window.api.gh.repoSlug({ repoPath: selectedRepo.path, repoId })
    void slugRequest
      .then((result) => {
        if (!cancelled) {
          setAnswer({ contextKey, slug: result })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAnswer(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [repoId, contextKey, selectedRepo, isGit, target])

  return answer?.contextKey === contextKey ? answer.slug : null
}
