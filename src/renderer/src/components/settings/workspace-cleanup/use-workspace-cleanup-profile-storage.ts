import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { ensureLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import {
  runtimeEnvironmentCapabilityProof,
  type RuntimeCapabilityProof
} from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY,
  type WorkspaceCleanupProfileStorageStatus,
  type WorkspaceCleanupTemporaryPreview
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

export function useWorkspaceCleanupProfileStorage(owner: RuntimeClientTarget): {
  status: WorkspaceCleanupProfileStorageStatus | null
  unsupported: boolean
  failure: boolean
  busy: boolean
  start: () => void
  supportsTemporaryCleanup: boolean
  previewTemporaryCleanup: (
    discardGeneratedOutputs: boolean,
    signal: AbortSignal
  ) => Promise<WorkspaceCleanupTemporaryPreview>
  cleanupTemporary: (discardGeneratedOutputs: boolean) => Promise<boolean>
} {
  const environmentId = runtimeTargetEnvironmentId(owner)
  const ownerKey = environmentId ?? 'local'
  const currentOwner = useRef<string | null>(ownerKey)
  currentOwner.current = ownerKey
  const requestEpoch = useRef(0)
  const reviewedHost = useRef<{
    ownerKey: string
    discardGeneratedOutputs: boolean
    proof: RuntimeCapabilityProof | null
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{
    ownerKey: string
    status: WorkspaceCleanupProfileStorageStatus
  } | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const [failure, setFailure] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reclaimUnsupported, setReclaimUnsupported] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const epoch = ++requestEpoch.current
    setUnsupported(false)
    setFailure(false)
    setReclaimUnsupported(false)
    void callRuntimeRpc<WorkspaceCleanupProfileStorageStatus>(
      runtimeTargetForOwnerEnvironment(environmentId),
      'workspaceCleanup.profileStorage.status',
      undefined,
      { signal: abort.signal, background: true }
    ).then(
      (status) => {
        if (!abort.signal.aborted && requestEpoch.current === epoch) {
          setState({ ownerKey, status })
        }
      },
      (error: unknown) => {
        if (abort.signal.aborted || requestEpoch.current !== epoch) {
          return
        }
        if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
          setUnsupported(true)
        } else {
          setFailure(true)
        }
      }
    )
    return () => abort.abort()
  }, [environmentId, ownerKey, revision])
  useEffect(() => {
    currentOwner.current = ownerKey
    reviewedHost.current = null
    setBusy(false)
    return () => {
      currentOwner.current = null
    }
  }, [ownerKey])
  const status = state?.ownerKey === ownerKey ? state.status : null
  useEffect(() => {
    if (!status?.running && !status?.temporaryCleanup?.running) {
      return
    }
    const timer = setTimeout(() => setRevision((value) => value + 1), 2_000)
    return () => clearTimeout(timer)
  }, [status])
  const start = useCallback(() => {
    if (busy) {
      return
    }
    const epoch = ++requestEpoch.current
    setBusy(true)
    setFailure(false)
    void callRuntimeRpc<WorkspaceCleanupProfileStorageStatus>(
      runtimeTargetForOwnerEnvironment(environmentId),
      'workspaceCleanup.profileStorage.start',
      { refresh: true },
      { wake: true }
    )
      .then(
        (next) => {
          if (currentOwner.current === ownerKey && requestEpoch.current === epoch) {
            setState({ ownerKey, status: next })
          }
        },
        () => {
          if (currentOwner.current === ownerKey && requestEpoch.current === epoch) {
            setFailure(true)
          }
        }
      )
      .finally(() => {
        if (currentOwner.current === ownerKey && requestEpoch.current === epoch) {
          setBusy(false)
        }
      })
  }, [busy, environmentId, ownerKey])
  const requireCleanupCapability = useCallback(
    async (epoch: number): Promise<RuntimeCapabilityProof | null> => {
      const proof = environmentId
        ? await runtimeEnvironmentCapabilityProof(
            environmentId,
            WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY
          )
        : null
      const supported = proof
        ? proof.supported
        : (await ensureLocalRuntimeCapabilities())?.includes(
            WORKSPACE_CLEANUP_PROFILE_STORAGE_RECLAIM_CAPABILITY
          ) === true
      if (currentOwner.current !== ownerKey || requestEpoch.current !== epoch) {
        throw new DOMException('The selected computer changed.', 'AbortError')
      }
      if (!supported) {
        setReclaimUnsupported(true)
        throw new Error('Temporary cleanup is unavailable on this computer.')
      }
      return proof
    },
    [environmentId, ownerKey]
  )
  const previewTemporaryCleanup = useCallback(
    async (
      discardGeneratedOutputs: boolean,
      signal: AbortSignal
    ): Promise<WorkspaceCleanupTemporaryPreview> => {
      const epoch = requestEpoch.current
      const proof = await requireCleanupCapability(epoch)
      if (signal.aborted) {
        throw new DOMException('Preview cancelled.', 'AbortError')
      }
      try {
        const result = await callRuntimeRpc<WorkspaceCleanupTemporaryPreview>(
          runtimeTargetForOwnerEnvironment(environmentId),
          'workspaceCleanup.profileStorage.temporaryPreview',
          { discardGeneratedOutputs },
          {
            signal,
            timeoutMs: 120_000,
            ...(proof
              ? {
                  expectedEnvironmentRuntimeId: proof.runtimeId,
                  expectedEnvironmentPairingRevision: proof.pairingRevision
                }
              : {})
          }
        )
        if (
          !signal.aborted &&
          currentOwner.current === ownerKey &&
          requestEpoch.current === epoch
        ) {
          reviewedHost.current = { ownerKey, discardGeneratedOutputs, proof }
        }
        return result
      } catch (error) {
        if (
          currentOwner.current === ownerKey &&
          hasRuntimeRpcErrorCode(error, 'method_not_found')
        ) {
          setReclaimUnsupported(true)
        }
        throw error
      }
    },
    [environmentId, ownerKey, requireCleanupCapability]
  )
  const cleanupTemporary = useCallback(
    async (discardGeneratedOutputs: boolean): Promise<boolean> => {
      if (busy) {
        return false
      }
      const epoch = ++requestEpoch.current
      setBusy(true)
      try {
        const reviewed = reviewedHost.current
        const proof = await requireCleanupCapability(epoch)
        if (
          !reviewed ||
          reviewed.ownerKey !== ownerKey ||
          reviewed.discardGeneratedOutputs !== discardGeneratedOutputs ||
          reviewed.proof?.runtimeId !== proof?.runtimeId
        ) {
          throw new Error('The selected computer changed. Review temporary cleanup again.')
        }
        const next = await callRuntimeRpc<WorkspaceCleanupProfileStorageStatus>(
          runtimeTargetForOwnerEnvironment(environmentId),
          'workspaceCleanup.profileStorage.temporaryCleanup',
          { discardGeneratedOutputs },
          {
            wake: true,
            ...(reviewed.proof
              ? {
                  expectedEnvironmentRuntimeId: reviewed.proof.runtimeId,
                  expectedEnvironmentPairingRevision: reviewed.proof.pairingRevision
                }
              : {})
          }
        )
        if (currentOwner.current !== ownerKey || requestEpoch.current !== epoch) {
          return false
        }
        setState({ ownerKey, status: next })
        return true
      } catch (error) {
        if (
          currentOwner.current === ownerKey &&
          hasRuntimeRpcErrorCode(error, 'method_not_found')
        ) {
          setReclaimUnsupported(true)
        }
        throw error
      } finally {
        if (currentOwner.current === ownerKey && requestEpoch.current === epoch) {
          setBusy(false)
        }
      }
    },
    [busy, environmentId, ownerKey, requireCleanupCapability]
  )
  return {
    status,
    unsupported,
    failure,
    busy,
    start,
    supportsTemporaryCleanup:
      !reclaimUnsupported && status !== null && Object.hasOwn(status, 'temporaryCleanup'),
    previewTemporaryCleanup,
    cleanupTemporary
  }
}
