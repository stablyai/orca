import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { createItsaplanClientForTarget } from '@/runtime/itsaplan/runtime-itsaplan-client'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import type { ItsaplanConnectionStatus } from '../../../../../shared/itsaplan/itsaplan-types'
import {
  buildTaskSourceContextFromRepo,
  type TaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import type { RepoOption } from '../name-field/smart-workspace-name-field-model'

export type ItsaplanSourceConnection = {
  /** Context of the repo's host only; every It's a Plan read for this repo goes through it. */
  hostContext: TaskSourceContext | null
  status: ItsaplanConnectionStatus | null
}

/** Why: the repo may run on another host than the Tasks page, and each host has its own It's a Plan connection. */
export function useItsaplanSourceConnection({
  selectedRepo,
  enabled
}: {
  selectedRepo: RepoOption | null
  enabled: boolean
}): ItsaplanSourceConnection {
  // A connect or disconnect from Settings changes this, so the repo host's status is read again.
  const connectionRevision = useAppStore((s) => s.itsaplanStatus)
  const hostContext = useMemo(
    () =>
      selectedRepo
        ? buildTaskSourceContextFromRepo({
            provider: 'itsaplan',
            projectId: selectedRepo.id,
            repo: selectedRepo
          })
        : null,
    [selectedRepo]
  )
  const hostKey = hostContext?.hostId ?? null
  const [loaded, setLoaded] = useState<{
    hostKey: string | null
    revision: ItsaplanConnectionStatus | null
    status: ItsaplanConnectionStatus
  } | null>(null)

  useEffect(() => {
    if (!enabled || !hostContext) {
      return
    }
    let cancelled = false
    createItsaplanClientForTarget(taskSourceRuntimeTarget(hostContext))
      .status()
      .catch(() => ({ connected: false, viewer: null, instance: null }))
      .then((status) => {
        if (!cancelled) {
          setLoaded({ hostKey: hostContext.hostId, revision: connectionRevision, status })
        }
      })
    return () => {
      cancelled = true
    }
  }, [connectionRevision, enabled, hostContext])

  return {
    hostContext,
    // A status read before a reconnect may name the replaced instance, so it waits for the reread.
    status:
      loaded && loaded.hostKey === hostKey && loaded.revision === connectionRevision
        ? loaded.status
        : null
  }
}
