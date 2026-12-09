import { settleTemporaryStorageRequest } from './workspace-cleanup-storage-request'
import { useCallback, useEffect, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeCapabilityProof } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { storageReclaimCapabilityProof } from './storage-reclaim-capability'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  WorkspaceCleanupProfileStorageStatus,
  WorkspaceCleanupTemporaryPreview
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

export function useWorkspaceCleanupProfileStorage(owner: RuntimeClientTarget): {
  status: WorkspaceCleanupProfileStorageStatus | null
  unsupported: boolean
  failure: boolean
  busy: boolean
  start: () => void
  supportsTemporaryCleanup: boolean
  supportsScratchCleanup: boolean
  previewTemporaryCleanup: (
    discardGeneratedOutputs: boolean,
    signal: AbortSignal,
    includeLegacyScratch?: boolean,
    expireGitSandboxes?: boolean
  ) => Promise<WorkspaceCleanupTemporaryPreview>
  cleanupTemporary: (
    discardGeneratedOutputs: boolean,
    includeLegacyScratch?: boolean,
    expireGitSandboxes?: boolean
  ) => Promise<boolean>
} {
  const environmentId = runtimeTargetEnvironmentId(owner)
  const ownerKey = environmentId ?? 'local'
  const currentOwner = useRef<string | null>(ownerKey)
  const requestEpoch = useRef(0)
  const reviewedHost = useRef<{
    ownerKey: string
    discardGeneratedOutputs: boolean
    includeLegacyScratch: boolean
    expireGitSandboxes: boolean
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
  const [supportsScratchCleanup, setSupportsScratchCleanup] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const epoch = ++requestEpoch.current
    setUnsupported(false)
    setFailure(false)
    setReclaimUnsupported(false)
    setSupportsScratchCleanup(false)
    void storageReclaimCapabilityProof(environmentId, true).then(
      ({ supported }) => {
        if (!abort.signal.aborted && currentOwner.current === ownerKey) {
          setSupportsScratchCleanup(supported)
        }
      },
      () => {}
    )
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
    async (epoch: number, extended = false): Promise<RuntimeCapabilityProof | null> => {
      const { proof, supported } = await storageReclaimCapabilityProof(environmentId, extended)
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
  const onRequestFailure = useCallback(
    (error: unknown) => {
      if (currentOwner.current === ownerKey && hasRuntimeRpcErrorCode(error, 'method_not_found')) {
        setReclaimUnsupported(true)
      }
    },
    [ownerKey]
  )
  const previewTemporaryCleanup = useCallback(
    async (
      discardGeneratedOutputs: boolean,
      signal: AbortSignal,
      includeLegacyScratch = false,
      expireGitSandboxes = false
    ): Promise<WorkspaceCleanupTemporaryPreview> => {
      const epoch = requestEpoch.current
      const proof = await requireCleanupCapability(
        epoch,
        includeLegacyScratch || expireGitSandboxes
      )
      if (signal.aborted) {
        throw new DOMException('Preview cancelled.', 'AbortError')
      }
      return settleTemporaryStorageRequest(async () => {
        const result = await callRuntimeRpc<WorkspaceCleanupTemporaryPreview>(
          runtimeTargetForOwnerEnvironment(environmentId),
          'workspaceCleanup.profileStorage.temporaryPreview',
          {
            discardGeneratedOutputs,
            ...(includeLegacyScratch ? { includeLegacyScratch: true } : {}),
            ...(expireGitSandboxes ? { expireGitSandboxes: true } : {})
          },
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
          reviewedHost.current = {
            ownerKey,
            discardGeneratedOutputs,
            includeLegacyScratch,
            expireGitSandboxes,
            proof
          }
        }
        return result
      }, onRequestFailure)
    },
    [environmentId, ownerKey, requireCleanupCapability, onRequestFailure]
  )
  const cleanupTemporary = useCallback(
    async (
      discardGeneratedOutputs: boolean,
      includeLegacyScratch = false,
      expireGitSandboxes = false
    ): Promise<boolean> => {
      if (busy) {
        return false
      }
      const epoch = ++requestEpoch.current
      setBusy(true)
      return settleTemporaryStorageRequest(
        async () => {
          const reviewed = reviewedHost.current
          const proof = await requireCleanupCapability(
            epoch,
            includeLegacyScratch || expireGitSandboxes
          )
          if (
            !reviewed ||
            reviewed.ownerKey !== ownerKey ||
            reviewed.discardGeneratedOutputs !== discardGeneratedOutputs ||
            reviewed.includeLegacyScratch !== includeLegacyScratch ||
            reviewed.expireGitSandboxes !== expireGitSandboxes ||
            reviewed.proof?.runtimeId !== proof?.runtimeId
          ) {
            throw new Error('The selected computer changed. Review temporary cleanup again.')
          }
          const next = await callRuntimeRpc<WorkspaceCleanupProfileStorageStatus>(
            runtimeTargetForOwnerEnvironment(environmentId),
            'workspaceCleanup.profileStorage.temporaryCleanup',
            {
              discardGeneratedOutputs,
              ...(includeLegacyScratch ? { includeLegacyScratch: true } : {}),
              ...(expireGitSandboxes ? { expireGitSandboxes: true } : {})
            },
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
        },
        onRequestFailure,
        () => {
          if (currentOwner.current === ownerKey && requestEpoch.current === epoch) {
            setBusy(false)
          }
        }
      )
    },
    [busy, environmentId, ownerKey, requireCleanupCapability, onRequestFailure]
  )
  return {
    status,
    unsupported,
    failure,
    busy,
    start,
    supportsScratchCleanup,
    supportsTemporaryCleanup:
      !reclaimUnsupported && status !== null && Object.hasOwn(status, 'temporaryCleanup'),
    previewTemporaryCleanup,
    cleanupTemporary
  }
}
