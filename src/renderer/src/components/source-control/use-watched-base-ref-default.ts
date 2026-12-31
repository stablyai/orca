import { useEffect, useState } from 'react'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { watchRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

/** A repo's default branch and remote count on its host, kept current while the view is active. */
export function useWatchedBaseRefDefault(
  hostId: ExecutionHostId | null,
  repoId: string
): { defaultBaseRef: string | null; remoteCount: number } {
  const viewActive = useAppStateViewActive()
  // Leave unknown defaults null; origin/main may not exist.
  const [defaultBaseRef, setDefaultBaseRef] = useState<string | null>(null)
  // Suppress multi-remote hints until a reliable count arrives; zero also represents failure.
  const [remoteCount, setRemoteCount] = useState<number>(0)

  useEffect(() => {
    // Drop the previous repo’s default before loading so its Following label cannot describe the new repo.
    setDefaultBaseRef(null)
    setRemoteCount(0)
  }, [hostId, repoId])

  useEffect(() => {
    if (!viewActive || !hostId) {
      return
    }
    return watchRuntimeRepoBaseRefDefault(hostId, repoId, {
      onResult: (result) => {
        setDefaultBaseRef(result.defaultBaseRef)
        setRemoteCount(result.remoteCount)
      },
      onError: (err) => {
        console.error('[BaseRefPicker] getBaseRefDefault failed', err)
        setDefaultBaseRef(null)
        setRemoteCount(0)
      }
    })
  }, [hostId, repoId, viewActive])

  return { defaultBaseRef, remoteCount }
}
