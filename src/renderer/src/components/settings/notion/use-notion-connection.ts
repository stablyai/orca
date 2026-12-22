import { useCallback, useEffect, useState } from 'react'
import type { NotionConnectionStatus } from '../../../../../shared/notion/notion-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  notionStatus,
  subscribeNotionConnectionChanged
} from '@/runtime/notion/runtime-notion-client'

const DISCONNECTED: NotionConnectionStatus = { connected: false, workspace: null }

export function useNotionConnection(
  target: RuntimeClientTarget,
  organisationId?: string
): {
  checking: boolean
  /** The computer did not answer, so `status` is only a fallback. */
  failed: boolean
  status: NotionConnectionStatus
  reload: () => void
} {
  const [loaded, setLoaded] = useState<{
    target: RuntimeClientTarget
    organisationId: string | undefined
    status: NotionConnectionStatus | null
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => subscribeNotionConnectionChanged(reload), [reload])
  useEffect(() => {
    let cancelled = false
    void notionStatus(target, organisationId)
      // An older or unreachable server reads as disconnected.
      .catch(() => null)
      .then((status) => {
        if (!cancelled) {
          setLoaded({ target, organisationId, status })
        }
      })
    return () => {
      cancelled = true
    }
  }, [target, organisationId, revision])
  const current =
    loaded?.target === target && loaded.organisationId === organisationId ? loaded : null
  return {
    checking: current === null,
    failed: current !== null && current.status === null,
    status: current?.status ?? DISCONNECTED,
    reload
  }
}
