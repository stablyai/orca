import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { hasRecentUserGestureFor } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { useAppStore } from '@/store/index'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  buildDocPreviewGrantRequestFromOwner,
  docPreviewGrantRequestKey,
  type DocPreviewGrantLocation
} from './doc-preview-grants'

export type PreviewHostReadiness = 'live' | 'connecting' | 'other'
export type DocPreviewRemintSource = 'initial' | 'manual' | 'auto-recovery'

export type DocPreviewRemintState = {
  count: number
  source: DocPreviewRemintSource
  /** Document + owner identity targeted by manual retry so later changes never inherit its bypass. */
  targetKey: string | null
}

export const INITIAL_DOC_PREVIEW_REMINT: DocPreviewRemintState = {
  count: 0,
  source: 'initial',
  targetKey: null
}

type PendingDocPreviewEpisode = {
  documentKey: string
  confirmedRemote: boolean
  passive: boolean
}

export type DocPreviewRecoveryLatest = {
  documentKey: string
  ownerEnvironmentId: string | null
  explicitManualRetry: boolean
  needsReadiness: boolean
  remintSource: DocPreviewRemintSource
}

export type DocPreviewRecoveryActions = {
  shouldWaitForHost: (request: DocPreviewGrantLocation | null) => boolean
  beginHostWait: (request: DocPreviewGrantLocation | null) => void
  beginMint: (request: DocPreviewGrantLocation) => { passive: boolean }
  snapshotContact: (request: DocPreviewGrantLocation) => void
  clearPending: (documentKey: string) => void
  settle: (outcome: 'ok' | 'fail', documentKey: string) => void
  syncLatest: (next: DocPreviewRecoveryLatest) => void
  resetForDocument: (documentKey: string) => void
  markAutoRetry: (documentKey: string) => void
  hasContactRegainedSinceLoadStart: (environmentId: string) => boolean
}

export function classifyDocPreviewStoppedHttpStatus(
  httpStatus: number | null
): 'ok' | 'ready-only' | 'too-large' | 'fail' {
  if (httpStatus === null || httpStatus < 400) {
    return 'ok'
  }
  if (httpStatus === 403) {
    return 'ready-only'
  }
  return httpStatus === 413 ? 'too-large' : 'fail'
}

export function selectPreviewHostReadiness(
  entry: RuntimeEnvironmentStatus | undefined
): PreviewHostReadiness {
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

export function readCurrentPreviewHostReadiness(
  environmentId: string | null
): PreviewHostReadiness {
  if (environmentId === null) {
    return 'other'
  }
  return selectPreviewHostReadiness(runtimeHostStatusEntry(readRuntimeStatuses(), environmentId))
}

export function isPreviewStartupSettled(store: {
  startupWorktreeRefreshCompleted: boolean
  runtimeEnvironmentCatalogSettled: boolean
  runtimeEnvironmentCatalogHydrated: boolean
}): boolean {
  return (
    store.startupWorktreeRefreshCompleted &&
    (store.runtimeEnvironmentCatalogSettled || store.runtimeEnvironmentCatalogHydrated)
  )
}

export function readPreviewStartupSettled(): boolean {
  return isPreviewStartupSettled(useAppStore.getState())
}

export function readDocPreviewGrantRequest(
  worktreeId: string,
  filePath: string,
  worktreeRoot: string | null,
  runtimeEnvironmentId: string | null
): { grantRequest: DocPreviewGrantLocation | null; grantRequestKey: string | null } {
  const store = useAppStore.getState()
  const resolvedRoot = worktreeRoot ?? store.getKnownWorktreeById(worktreeId)?.path ?? null
  const resolvedEnvId =
    runtimeEnvironmentId ?? runtimeEnvironmentIdOrLocalUnlessTwin(store, worktreeId)
  const request = buildDocPreviewGrantRequestFromOwner(
    worktreeId,
    filePath,
    resolvedRoot,
    resolvedEnvId
  )
  return {
    grantRequest: request,
    grantRequestKey: request ? docPreviewGrantRequestKey(request) : null
  }
}

export function computePreviewHostWaitNeeded(args: {
  hasGrantRequest: boolean
  ownerEnvironmentId: string | null
  startupSettled: boolean
  hostReadiness: PreviewHostReadiness
  explicitManualRetry: boolean
}): boolean {
  const {
    hasGrantRequest,
    ownerEnvironmentId,
    startupSettled,
    hostReadiness,
    explicitManualRetry
  } = args
  const hostActivelyConnecting = hostReadiness === 'connecting'
  if (!hasGrantRequest) {
    return !startupSettled || hostActivelyConnecting
  }
  if (explicitManualRetry || ownerEnvironmentId === null || hostReadiness === 'live') {
    return false
  }
  const isRelayedWslHost = parseRelayedWslHostEnvironmentId(ownerEnvironmentId) !== null
  return (
    (hostActivelyConnecting || (!startupSettled && !isRelayedWslHost)) &&
    !hasRecentUserGestureFor(ownerEnvironmentId)
  )
}

export function isPreviewRuntimeHostLive(environmentId: string): boolean {
  const entry = runtimeHostStatusEntry(readRuntimeStatuses(), environmentId)
  return (
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry)) ||
    useAppStore.getState().wslHostStatuses?.[environmentId]?.state === 'ready'
  )
}

export function createDocPreviewRecoveryActions(
  initialLatest: DocPreviewRecoveryLatest,
  onRequestReadinessCheck: () => void
): DocPreviewRecoveryActions {
  let latest = initialLatest
  let contactAtLoadStart: RuntimeHostContact | null = null
  let pendingEpisode: PendingDocPreviewEpisode | null = null

  return {
    syncLatest: (next) => {
      latest = next
    },
    resetForDocument: (documentKey) => {
      if (pendingEpisode && pendingEpisode.documentKey !== documentKey) {
        pendingEpisode = null
      }
      contactAtLoadStart = null
    },
    markAutoRetry: (documentKey) => {
      contactAtLoadStart = null
      pendingEpisode = { documentKey, confirmedRemote: true, passive: true }
    },
    hasContactRegainedSinceLoadStart: (environmentId) =>
      contactAtLoadStart !== null &&
      runtimeHostContactRegainedSince(contactAtLoadStart, environmentId),
    shouldWaitForHost: (request) => {
      const envId =
        request?.owner.kind === 'runtime' ? request.owner.environmentId : latest.ownerEnvironmentId
      return computePreviewHostWaitNeeded({
        hasGrantRequest: request !== null,
        ownerEnvironmentId: envId,
        startupSettled: readPreviewStartupSettled(),
        hostReadiness: readCurrentPreviewHostReadiness(envId),
        explicitManualRetry: latest.explicitManualRetry
      })
    },
    beginHostWait: (request) => {
      const hasRemoteOwner = request?.owner.kind === 'runtime' || latest.ownerEnvironmentId !== null
      pendingEpisode = {
        documentKey: latest.documentKey,
        confirmedRemote:
          pendingEpisode?.documentKey === latest.documentKey
            ? pendingEpisode.confirmedRemote || hasRemoteOwner
            : hasRemoteOwner,
        passive: true
      }
      if (!latest.needsReadiness) {
        onRequestReadinessCheck()
      }
    },
    beginMint: (request) => {
      contactAtLoadStart = readRuntimeHostContact(request.owner.environmentId)
      if (latest.explicitManualRetry) {
        if (pendingEpisode?.documentKey === latest.documentKey) {
          pendingEpisode = null
        }
        return { passive: false }
      }
      if (pendingEpisode?.documentKey === latest.documentKey && request.owner.kind === 'runtime') {
        pendingEpisode.confirmedRemote = true
      }
      return {
        passive:
          latest.remintSource === 'auto-recovery' ||
          (pendingEpisode?.documentKey === latest.documentKey && pendingEpisode.passive)
      }
    },
    snapshotContact: (request) => {
      contactAtLoadStart = readRuntimeHostContact(request.owner.environmentId)
    },
    clearPending: (key) => {
      if (pendingEpisode?.documentKey === key) {
        pendingEpisode = null
      }
    },
    settle: (outcome, key) => {
      if (!pendingEpisode || pendingEpisode.documentKey !== key) {
        return
      }
      const settled = pendingEpisode
      pendingEpisode = null
      if (settled.confirmedRemote) {
        observeRemoteOutcome(
          outcome === 'ok' ? 'doc_preview_recover_ok' : 'doc_preview_recover_fail'
        )
      }
    }
  }
}
