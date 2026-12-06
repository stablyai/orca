import { useEffect, useState } from 'react'
import type { GiteaAccountRepository } from '../../../../../../shared/gitea/gitea-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { resolveAddRepoRuntimeTarget } from '../host-selection/add-repo-runtime-owner'

const LIST_TIMEOUT_MS = 60_000

function listOnCloneHost(
  runtimeEnvironmentId: string | null | undefined
): Promise<GiteaAccountRepository[]> {
  const target = resolveAddRepoRuntimeTarget(runtimeEnvironmentId)
  return target.kind === 'environment'
    ? callRuntimeRpc<GiteaAccountRepository[]>(target, 'gitea.listAccountRepositories', undefined, {
        timeoutMs: LIST_TIMEOUT_MS
      })
    : window.api.gitea.listAccountRepositories()
}

/** Repositories of the Gitea accounts connected on the host the clone will run on. */
export function useGiteaAccountRepositories(
  runtimeEnvironmentId: string | null | undefined
): GiteaAccountRepository[] {
  const [listing, setListing] = useState<{
    hostKey: string
    repositories: GiteaAccountRepository[]
  } | null>(null)
  const hostKey = runtimeEnvironmentId?.trim() ?? ''

  useEffect(() => {
    let cancelled = false
    void listOnCloneHost(hostKey)
      .then((repositories) => {
        if (!cancelled) {
          setListing({ hostKey, repositories })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [hostKey])

  return listing?.hostKey === hostKey ? listing.repositories : []
}
