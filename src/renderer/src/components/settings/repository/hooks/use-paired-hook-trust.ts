import { useEffect, useState } from 'react'
import {
  isPairedRuntimeHostId,
  readPairedHostOrcaHookTrust,
  subscribePairedHostOrcaHookTrust
} from '@/runtime/repo-hooks/remote-orca-hook-trust'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { PersistedTrustedOrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'

export function usePairedHookTrust(hostId: ExecutionHostId) {
  const isPairedHost = isPairedRuntimeHostId(hostId)
  const [unconfirmed, setUnconfirmed] = useState<{
    hostId: ExecutionHostId
    repoId: string
  } | null>(null)
  const [trustRefresh, setTrustRefresh] = useState(0)
  const [pairedTrustState, setPairedTrustState] = useState<{
    hostId: ExecutionHostId
    trust: PersistedTrustedOrcaHooks | null
    status: 'loading' | 'ready' | 'error'
  }>({ hostId, trust: null, status: isPairedHost ? 'loading' : 'ready' })
  useEffect(() => {
    if (!isPairedHost) {
      return
    }
    const controller = new AbortController()
    let revision = 0
    let status: 'loading' | 'ready' | 'error' = 'loading'
    const applyTrust = (trust: PersistedTrustedOrcaHooks): void => {
      revision += 1
      status = 'ready'
      setPairedTrustState({ hostId, trust, status: 'ready' })
      setUnconfirmed(null)
    }
    const unsubscribe = subscribePairedHostOrcaHookTrust(hostId, (trust) => {
      if (!controller.signal.aborted) {
        applyTrust(trust)
      }
    })
    const loadTrust = (): void => {
      const readRevision = revision
      status = 'loading'
      void readPairedHostOrcaHookTrust(hostId, {
        signal: controller.signal,
        background: true
      }).then(
        (trust) => {
          if (!controller.signal.aborted && revision === readRevision) {
            applyTrust(trust ?? {})
          }
        },
        () => {
          if (!controller.signal.aborted && revision === readRevision) {
            status = 'error'
            setPairedTrustState({ hostId, trust: null, status: 'error' })
          }
        }
      )
    }
    loadTrust()
    const retryOnFocus = (): void => {
      if (!controller.signal.aborted && status === 'error') {
        loadTrust()
      }
    }
    window.addEventListener('focus', retryOnFocus)
    return () => {
      controller.abort()
      unsubscribe()
      window.removeEventListener('focus', retryOnFocus)
    }
  }, [hostId, isPairedHost, trustRefresh])
  function refreshTrust(): void {
    setPairedTrustState((current) =>
      current.hostId === hostId ? { hostId, trust: null, status: 'loading' } : current
    )
    setTrustRefresh((revision) => revision + 1)
  }
  return { pairedTrustState, refreshTrust, unconfirmed, setUnconfirmed }
}
