import { useEffect, useState } from 'react'
import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { Repo } from '#shared/repository/repo-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

/** The selected repo's GitHub identity. After a repo switch the old one stays until the new answer arrives. */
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
  const [slug, setSlug] = useState<GitHubRepositoryIdentity | null>(null)

  useEffect(() => {
    if (!selectedRepo?.path || !isGit || !target) {
      setSlug(null)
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
          setSlug(result)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSlug(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [repoId, selectedRepo, isGit, target])

  return slug
}
