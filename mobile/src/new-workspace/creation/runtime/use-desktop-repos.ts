import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { cachedHostRepos } from '../../../host-screen/catalog/host-list-queries'
import { listHostRepos } from '../../../worktree/repositories/server-repos'
import { useClientState } from '../../../query/host-mutation'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'

/** The paired computer's own projects: its cached rows at once, then its answer. */
export function useDesktopRepos({
  client,
  hostId,
  visible
}: {
  client: RpcClient | null
  hostId: string | undefined
  visible: boolean
}) {
  const queryClient = useQueryClient()
  // The host list's repos, so the form opens with them while repo.list answers.
  const [initialRepos] = useState(() => cachedHostRepos<MobileWorkspaceRepo>(queryClient, hostId))
  const [repos, setRepos] = useState<MobileWorkspaceRepo[]>(initialRepos ?? [])
  const [settled, setSettled] = useState(false)
  const [loading, setLoading] = useState(initialRepos == null)
  // Null until a read fails; an empty string is a refusal with no reason to show.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  // Read again after an outage: a read caught by it fails, and nobody would ask a second time.
  const online = useClientState(client) === 'connected'

  useEffect(() => {
    if (!visible || !client || !online) {
      return
    }
    let stale = false
    setLoading(true)
    setLoadError(null)
    void listHostRepos<MobileWorkspaceRepo>(client)
      .then((listed) => {
        if (stale) {
          return
        }
        if (!listed) {
          setLoadError('')
          return
        }
        setRepos(listed)
      })
      .catch((err: unknown) => {
        if (!stale) {
          setLoadError(err instanceof Error ? err.message : '')
        }
      })
      .finally(() => {
        if (!stale) {
          setSettled(true)
          setLoading(false)
        }
      })
    return () => {
      stale = true
    }
  }, [visible, client, hostId, loadAttempt, online])

  return {
    repos,
    settled,
    loading,
    loadError,
    reload: () => setLoadAttempt((attempt) => attempt + 1)
  }
}
