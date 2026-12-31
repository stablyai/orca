import { useEffect, useState } from 'react'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Repo } from '#shared/repository/repo-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

/** The selected repo's GitHub identity, or null until it is known. */
export function useSelectedRepoSlug({
  repoId,
  selectedRepo,
  isGit,
  target
}: {
  repoId: string
  selectedRepo: Repo | undefined
  isGit: boolean
  target: RuntimeClientTarget | null
}): GitHubRepositoryIdentity | null {
  const hostId = selectedRepo ? getRepoExecutionHostId(selectedRepo) : null
  // Keeps the repo it was asked for, so a switch never shows the previous repo's answer.
  const [answer, setAnswer] = useState<{
    repoId: string
    hostId: string | null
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
          setAnswer({ repoId, hostId, slug: result })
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
  }, [repoId, hostId, selectedRepo, isGit, target])

  return answer?.repoId === repoId && answer.hostId === hostId ? answer.slug : null
}
