import { useEffect, useState } from 'react'
import type { NotionConnectionStatus } from '../../../../../shared/notion/notion-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  notionStatus,
  subscribeNotionConnectionChanged
} from '@/runtime/notion/runtime-notion-client'

const DISCONNECTED: NotionConnectionStatus = { connected: false, workspace: null }

export function useNotionConnection(target: RuntimeClientTarget): {
  checking: boolean
  status: NotionConnectionStatus
} {
  const [loaded, setLoaded] = useState<{
    target: RuntimeClientTarget
    status: NotionConnectionStatus
  } | null>(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => subscribeNotionConnectionChanged(() => setRevision((value) => value + 1)), [])
  useEffect(() => {
    let cancelled = false
    void notionStatus(target)
      // An older or unreachable server reads as disconnected.
      .catch(() => DISCONNECTED)
      .then((status) => {
        if (!cancelled) {
          setLoaded({ target, status })
        }
      })
    return () => {
      cancelled = true
    }
  }, [target, revision])
  const current = loaded?.target === target ? loaded.status : null
  return { checking: current === null, status: current ?? DISCONNECTED }
}
