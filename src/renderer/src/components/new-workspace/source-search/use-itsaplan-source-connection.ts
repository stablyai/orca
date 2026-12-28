import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useProviderRuntimeSessionGeneration } from '@/runtime/hosts/observations/provider-runtime-context'
import { createItsaplanClientForTarget } from '@/runtime/itsaplan/runtime-itsaplan-client'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import type { ItsaplanConnectionStatus } from '#shared/itsaplan/itsaplan-types'
import {
  buildTaskSourceContextFromRepo,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import type { RepoOption } from '@/lib/workspace/creation/smart-workspace-name-field-model'

export type ItsaplanSourceConnection = {
  /** Context of the repo's host only; every It's a Plan read for this repo goes through it. */
  hostContext: TaskSourceContext | null
  status: ItsaplanConnectionStatus | null
  /** Changes on every status reread, so a credential swap that keeps the instance id still rescopes reads. */
  revision: number
  /** The host gave no answer, which is not a disconnect; `status` is null then. */
  failed: boolean
  retry: () => void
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
  const connectionRevision = useAppStoreKey('itsaplanStatus')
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
    status: ItsaplanConnectionStatus | null
    readId: number
  } | null>(null)
  const readCount = useRef(0)
  const sessionGeneration = useProviderRuntimeSessionGeneration()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((current) => current + 1), [])

  useEffect(() => {
    if (!enabled || !hostContext) {
      return
    }
    let cancelled = false
    createItsaplanClientForTarget(taskSourceRuntimeTarget(hostContext))
      .status()
      .catch(() => null)
      .then((status) => {
        if (!cancelled) {
          readCount.current += 1
          setLoaded({
            hostKey: hostContext.hostId,
            revision: connectionRevision,
            status,
            readId: readCount.current
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [attempt, connectionRevision, enabled, hostContext, sessionGeneration])

  const current =
    loaded && loaded.hostKey === hostKey && loaded.revision === connectionRevision ? loaded : null
  // A status read before a reconnect may name the replaced instance, so it waits for the reread.
  return {
    hostContext,
    status: current?.status ?? null,
    revision: current?.readId ?? 0,
    failed: current !== null && current.status === null,
    retry
  }
}
