import { useEffect, useState } from 'react'
import { readMirroredKeyOrStore } from '../../storage/mirrored-storage-keys'
import { readLastVisitedWorktreeOnHost } from './last-visited-worktree-by-host'
import type { LastVisitedWorktreeOnHost } from '../row-presentation/host-list-highlight'
import {
  LAST_VISITED_WORKTREE_STORAGE_KEY,
  readLastVisitedWorktreeRepoId
} from './last-visited-worktree-repo'

export function useLastVisitedWorktreeRepoId(
  hostId: string | undefined,
  enabled: boolean
): { loaded: boolean; repoId: string | null; visit: LastVisitedWorktreeOnHost | null } {
  const [visit, setVisit] = useState<LastVisitedWorktreeOnHost | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    setVisit(null)
    if (!enabled || !hostId) {
      setLoaded(enabled)
      return
    }
    let stale = false
    setLoaded(false)
    void readMirroredKeyOrStore(LAST_VISITED_WORKTREE_STORAGE_KEY)
      .then((raw) => {
        if (stale) {
          return
        }
        setVisit(readLastVisitedWorktreeOnHost(raw, hostId))
        setLoaded(true)
      })
      .catch(() => {
        if (!stale) {
          setLoaded(true)
        }
      })

    return () => {
      stale = true
    }
  }, [enabled, hostId])

  return { loaded, repoId: readLastVisitedWorktreeRepoId(visit), visit }
}
