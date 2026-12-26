import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { DocPreviewFileFailureReason } from '../../../../../shared/document-preview/doc-preview-scheme'
import type { DocPreviewGrantHandle, DocPreviewGrantLocation } from './doc-preview-grants'
import {
  computePreviewHostWaitNeeded,
  createDocPreviewRecoveryActions,
  isPreviewRuntimeHostLive,
  isPreviewStartupSettled,
  readDocPreviewGrantRequest,
  selectPreviewHostReadiness,
  type DocPreviewRecoveryActions,
  type DocPreviewRemintState
} from './doc-preview-host-readiness'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'

export function useDocPreviewHostRecovery({
  document: { worktreeId, filePath, runtimeEnvironmentId },
  worktreeRoot,
  isActive,
  grant,
  state,
  failureReason,
  remint,
  manualTargetKey,
  handleAutoHardReload
}: {
  document: { worktreeId: string; filePath: string; runtimeEnvironmentId: string | null }
  worktreeRoot: string | null
  isActive: boolean
  grant: DocPreviewGrantHandle | null
  state: 'loading' | 'ready' | 'unavailable' | 'crashed'
  failureReason: DocPreviewFileFailureReason | null
  remint: DocPreviewRemintState
  manualTargetKey: string
  handleAutoHardReload: () => void
}): {
  documentKey: string
  grantRequest: DocPreviewGrantLocation | null
  grantRequestKey: string | null
  awaitingHost: boolean
  waitCheckCount: number
  recoveryRef: RefObject<DocPreviewRecoveryActions>
} {
  const documentKey = `${worktreeId}\0${filePath}`
  const needsFreshGrant = state === 'unavailable' || failureReason !== null
  const [waitCheckCount, setWaitCheckCount] = useState(0)

  const { grantRequest, grantRequestKey } = useMemo(
    () => readDocPreviewGrantRequest(worktreeId, filePath, worktreeRoot, runtimeEnvironmentId),
    [filePath, runtimeEnvironmentId, worktreeId, worktreeRoot]
  )

  const ownerEnvironmentId =
    grantRequest?.owner.kind === 'runtime' ? grantRequest.owner.environmentId : runtimeEnvironmentId
  const explicitManualRetry = remint.source === 'manual' && remint.targetKey === manualTargetKey
  const requestChangedForLoadedGrant =
    grant !== null &&
    grantRequestKey !== null &&
    grant.requestKey !== undefined &&
    grant.requestKey !== grantRequestKey
  const needsReadiness =
    requestChangedForLoadedGrant ||
    (grant === null && state === 'loading' && failureReason === null)

  const startupSettled = useAppStoreFields(
    [
      'startupWorktreeRefreshCompleted',
      'runtimeEnvironmentCatalogSettled',
      'runtimeEnvironmentCatalogHydrated'
    ],
    isPreviewStartupSettled
  )
  const hostReadiness = useRuntimeHostStatusSelector(
    needsReadiness ? ownerEnvironmentId : null,
    selectPreviewHostReadiness
  )
  const awaitingHost = needsReadiness
    ? computePreviewHostWaitNeeded({
        hasGrantRequest: grantRequestKey !== null,
        ownerEnvironmentId,
        startupSettled,
        hostReadiness,
        explicitManualRetry
      })
    : false

  const recoveryRef = useRef<DocPreviewRecoveryActions>(
    createDocPreviewRecoveryActions(
      {
        documentKey,
        ownerEnvironmentId,
        explicitManualRetry,
        needsReadiness,
        remintSource: remint.source
      },
      () => setWaitCheckCount((count) => count + 1)
    )
  )

  useLayoutEffect(() => {
    recoveryRef.current.syncLatest({
      documentKey,
      ownerEnvironmentId,
      explicitManualRetry,
      needsReadiness,
      remintSource: remint.source
    })
  }, [documentKey, explicitManualRetry, needsReadiness, ownerEnvironmentId, remint.source])

  useEffect(() => {
    recoveryRef.current.resetForDocument(documentKey)
  }, [documentKey])

  useEffect(() => {
    if (
      !isActive ||
      grantRequestKey === null ||
      ownerEnvironmentId === null ||
      !needsFreshGrant ||
      failureReason === 'too-large'
    ) {
      return
    }
    let retried = false
    const retryIfHostLive = (): void => {
      if (retried || !isPreviewRuntimeHostLive(ownerEnvironmentId)) {
        return
      }
      retried = true
      recoveryRef.current.markAutoRetry(documentKey)
      handleAutoHardReload()
    }
    const unsubscribe = subscribeRuntimeHostContactRegained(ownerEnvironmentId, retryIfHostLive)
    if (recoveryRef.current.hasContactRegainedSinceLoadStart(ownerEnvironmentId)) {
      retryIfHostLive()
    }
    return unsubscribe
  }, [
    documentKey,
    failureReason,
    grantRequestKey,
    handleAutoHardReload,
    isActive,
    needsFreshGrant,
    ownerEnvironmentId
  ])

  return { documentKey, grantRequest, grantRequestKey, awaitingHost, waitCheckCount, recoveryRef }
}
