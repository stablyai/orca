import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { DocPreviewFileFailureReason } from '../../../../../shared/document-preview/doc-preview-scheme'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import {
  buildDocPreviewGrantRequest,
  docPreviewGrantRequestKey,
  type DocPreviewGrantHandle,
  type DocPreviewGrantLocation
} from './doc-preview-grants'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { useAppStore } from '@/store/index'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'

type PreviewReadiness = 'live' | 'connecting' | 'other'

export type DocPreviewRecoveryActions = {
  hostWaitNeeded: boolean
  snapshotContact: (request: DocPreviewGrantLocation) => void
  markPending: () => void
  settle: (outcome: 'ok' | 'fail') => void
}

function selectPreviewHostReadiness(entry: RuntimeEnvironmentStatus | undefined): PreviewReadiness {
  const contact = runtimeHostContactForEntry(entry)
  if (contact.verdict === 'live') {
    return 'live'
  }
  if (
    contact.verdict === 'unverifiable' &&
    (contact.reason === 'checking' || contact.reason === 'transport-connecting')
  ) {
    return 'connecting'
  }
  return 'other'
}

function isRuntimeHostLive(environmentId: string): boolean {
  const entry = runtimeHostStatusEntry(readRuntimeStatuses(), environmentId)
  return (
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) ||
    useAppStore.getState().wslHostStatuses?.[environmentId]?.state === 'ready'
  )
}

export function useDocPreviewHostRecovery({
  document: { worktreeId, filePath, runtimeEnvironmentId },
  isActive,
  grant,
  state,
  failureReason,
  handleHardReload
}: {
  document: { worktreeId: string; filePath: string; runtimeEnvironmentId: string | null }
  isActive: boolean
  grant: DocPreviewGrantHandle | null
  state: 'loading' | 'ready' | 'unavailable' | 'crashed'
  failureReason: DocPreviewFileFailureReason | null
  handleHardReload: () => void
}): {
  grantRequestKey: string | null
  awaitingHost: boolean
  recoveryRef: RefObject<DocPreviewRecoveryActions>
} {
  const needsFreshGrant = state === 'unavailable' || failureReason !== null
  const startupHydrated = useAppStoreFields(
    ['startupWorktreeRefreshCompleted', 'runtimeEnvironmentCatalogHydrated'],
    (store) => store.startupWorktreeRefreshCompleted && store.runtimeEnvironmentCatalogHydrated
  )
  const grantRequest = buildDocPreviewGrantRequest(useAppStore.getState(), worktreeId, filePath)
  const grantRequestKey = grantRequest ? docPreviewGrantRequestKey(grantRequest) : null
  const ownerEnvironmentId =
    grantRequest?.owner.kind === 'runtime' ? grantRequest.owner.environmentId : runtimeEnvironmentId
  const hostReadiness = useRuntimeHostStatusSelector(ownerEnvironmentId, selectPreviewHostReadiness)
  const hostLive = hostReadiness === 'live'
  const hostActivelyConnecting = hostReadiness === 'connecting'
  const isRelayedWslHost =
    ownerEnvironmentId !== null && parseRelayedWslHostEnvironmentId(ownerEnvironmentId) !== null
  const hostWaitNeeded =
    grantRequestKey === null
      ? !startupHydrated || hostActivelyConnecting
      : ownerEnvironmentId !== null &&
        !hostLive &&
        (hostActivelyConnecting || (!startupHydrated && !isRelayedWslHost)) &&
        !hasRecentUserGestureFor(ownerEnvironmentId)
  const awaitingHost =
    grant === null && state === 'loading' && failureReason === null && hostWaitNeeded

  const contactAtLoadStartRef = useRef<RuntimeHostContact | null>(null)
  const recoveryEpisodePendingRef = useRef(false)
  const recoveryRef = useRef<DocPreviewRecoveryActions>({
    hostWaitNeeded,
    snapshotContact: (request) => {
      contactAtLoadStartRef.current = readRuntimeHostContact(request.owner.environmentId)
    },
    markPending: () => {
      recoveryEpisodePendingRef.current = true
    },
    settle: (outcome) => {
      if (!recoveryEpisodePendingRef.current) {
        return
      }
      recoveryEpisodePendingRef.current = false
      observeRemoteOutcome(outcome === 'ok' ? 'doc_preview_recover_ok' : 'doc_preview_recover_fail')
    }
  })

  useLayoutEffect(() => {
    recoveryRef.current.hostWaitNeeded = hostWaitNeeded
  }, [hostWaitNeeded])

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
      if (retried || !isRuntimeHostLive(ownerEnvironmentId)) {
        return
      }
      retried = true
      contactAtLoadStartRef.current = null
      recoveryEpisodePendingRef.current = true
      handleHardReload()
    }
    const unsubscribe = subscribeRuntimeHostContactRegained(ownerEnvironmentId, retryIfHostLive)
    if (
      contactAtLoadStartRef.current &&
      runtimeHostContactRegainedSince(contactAtLoadStartRef.current, ownerEnvironmentId)
    ) {
      retryIfHostLive()
    }
    return unsubscribe
  }, [
    failureReason,
    grantRequestKey,
    handleHardReload,
    isActive,
    needsFreshGrant,
    ownerEnvironmentId
  ])

  return { grantRequestKey, awaitingHost, recoveryRef }
}
