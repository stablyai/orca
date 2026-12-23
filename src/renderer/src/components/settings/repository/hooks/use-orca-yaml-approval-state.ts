import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  isPairedRuntimeHostId,
  readPairedHostOrcaHookTrust,
  reposForPairedHookTrustHost,
  subscribePairedHostOrcaHookTrust
} from '@/runtime/repo-hooks/remote-orca-hook-trust'
import { sanitizeTrustedOrcaHooks } from '@/store/slices/ui/ui-slice-hydration-sanitizers'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { canUseRepoWideTrust } from '../../../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { PersistedTrustedOrcaHooks } from '../../../../../../shared/workspace-setup/orca-yaml-hook-types'

export type OrcaYamlApprovalState = {
  isPairedHost: boolean
  pairedTrustLoading: boolean
  pairedTrustError: boolean
  retryPairedTrust: () => void
  isApproved: boolean
  hasPartialApproval: boolean
  refreshDesktopResidue: () => void
}

function hasNonEmptyEntry(
  trust: PersistedTrustedOrcaHooks | null | undefined,
  repoId: string
): boolean {
  const entry = trust?.[repoId]
  return Boolean(entry && Object.keys(entry).length > 0)
}

export function useOrcaYamlApprovalState(
  repoId: string,
  hostId: ExecutionHostId
): OrcaYamlApprovalState {
  const host = parseExecutionHostId(hostId)
  const isPairedHost = host?.kind === 'runtime'
  // Settings can stay open through a disconnect, including a reconnect to the same runtime.
  const contact = useRuntimeHostStatusSelector(isPairedHost ? host.environmentId : null, (entry) =>
    entry?.status ? `${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}` : null
  )
  const [retry, setRetry] = useState(0)
  const trustKey = `${hostId}\0${contact ?? ''}:${retry}`
  const [pairedTrustState, setPairedTrustState] = useState<{
    trustKey: string
    trust: PersistedTrustedOrcaHooks | null
    status: 'loading' | 'ready' | 'error'
  }>({ trustKey, trust: null, status: isPairedHost ? 'loading' : 'ready' })
  const [desktopResidueState, setDesktopResidueState] = useState<{
    repoId: string
    hasResidue: boolean
  }>({ repoId, hasResidue: false })
  const [desktopRefreshToken, setDesktopRefreshToken] = useState(0)

  const refreshDesktopResidue = useCallback(() => {
    setDesktopRefreshToken((n) => n + 1)
  }, [])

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
      setPairedTrustState({ trustKey, trust, status: 'ready' })
    }
    const unsubscribe = subscribePairedHostOrcaHookTrust(hostId, (trust) => {
      if (controller.signal.aborted) {
        return
      }
      if (trust === null) {
        revision += 1
        setPairedTrustState({ trustKey, trust: null, status: 'loading' })
        loadTrust()
        return
      }
      applyTrust(trust)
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
            setPairedTrustState({ trustKey, trust: null, status: 'error' })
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
  }, [hostId, isPairedHost, trustKey])

  const repos = useAppStoreKey('repos')
  const repoTrust = useAppStoreEntry('trustedOrcaHooks', repoId)
  const hasDesktopRepoWithSameId = useMemo(
    () =>
      isPairedHost &&
      repos.some((r) => r.id === repoId && !isPairedRuntimeHostId(getRepoExecutionHostId(r))),
    [isPairedHost, repos, repoId]
  )

  useEffect(() => {
    if (!isPairedHost || hasDesktopRepoWithSameId) {
      return
    }
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet !== 'function') {
      return
    }
    let cancelled = false
    const readResidue = (): void => {
      void uiGet().then(
        (ui) => {
          if (!cancelled) {
            const persisted = sanitizeTrustedOrcaHooks(ui?.trustedOrcaHooks)
            setDesktopResidueState({ repoId, hasResidue: hasNonEmptyEntry(persisted, repoId) })
          }
        },
        () => undefined
      )
    }
    readResidue()
    window.addEventListener('focus', readResidue)
    return () => {
      cancelled = true
      window.removeEventListener('focus', readResidue)
    }
  }, [isPairedHost, hasDesktopRepoWithSameId, repoId, repoTrust, desktopRefreshToken])

  const pairedTrustLoading =
    isPairedHost &&
    (pairedTrustState.trustKey !== trustKey || pairedTrustState.status === 'loading')
  const pairedTrustError =
    isPairedHost && pairedTrustState.trustKey === trustKey && pairedTrustState.status === 'error'
  // Why canUseRepoWideTrust: matches worker-start --on and lets partial/versioned entries upgrade to Always trust.
  const { isApproved, hasPartialApproval } = useMemo(() => {
    const trustedOrcaHooks: PersistedTrustedOrcaHooks = isPairedHost
      ? pairedTrustState.trustKey === trustKey && pairedTrustState.trust
        ? pairedTrustState.trust
        : {}
      : repoTrust
        ? { [repoId]: repoTrust }
        : {}
    const trustRepos = [...reposForPairedHookTrustHost(repos, hostId)]
    const approved = canUseRepoWideTrust(trustedOrcaHooks, trustRepos, repoId)
    const hasLegacyDesktopResidue =
      isPairedHost &&
      !hasDesktopRepoWithSameId &&
      (Boolean(repoTrust && Object.keys(repoTrust).length > 0) ||
        (desktopResidueState.repoId === repoId && desktopResidueState.hasResidue))
    return {
      isApproved: approved,
      hasPartialApproval:
        !approved && (hasNonEmptyEntry(trustedOrcaHooks, repoId) || hasLegacyDesktopResidue)
    }
  }, [
    repos,
    isPairedHost,
    hasDesktopRepoWithSameId,
    pairedTrustState,
    trustKey,
    desktopResidueState,
    repoTrust,
    repoId,
    hostId
  ])

  return {
    isPairedHost,
    pairedTrustLoading,
    pairedTrustError,
    retryPairedTrust: () => setRetry((n) => n + 1),
    isApproved,
    hasPartialApproval,
    refreshDesktopResidue
  }
}
