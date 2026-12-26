import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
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
import type { DocPreviewFileFailureReason } from '../../../../../shared/document-preview/doc-preview-scheme'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  buildDocPreviewGrantRequestFromOwner,
  docPreviewGrantRequestKey,
  releaseDocPreviewGrant,
  type DocPreviewGrantHandle,
  type DocPreviewGrantLocation
} from './doc-preview-grants'

type HostReadiness = 'live' | 'connecting' | 'other'
type RemintSource = 'initial' | 'manual' | 'auto-recovery'
type PreviewState = 'loading' | 'ready' | 'unavailable' | 'crashed'
type Remint = { count: number; source: RemintSource; targetKey: string | null }
type Latest = {
  docKey: string
  ownerEnvId: string | null
  manual: boolean
  needsReady: boolean
  source: RemintSource
}

const selectHostReadiness = (entry: RuntimeEnvironmentStatus | undefined): HostReadiness => {
  const c = runtimeHostContactForEntry(entry)
  return c.verdict === 'live'
    ? 'live'
    : c.verdict === 'unverifiable' &&
        (c.reason === 'checking' || c.reason === 'transport-connecting')
      ? 'connecting'
      : 'other'
}

const isStartupSettled = (s: {
  startupWorktreeRefreshCompleted: boolean
  runtimeEnvironmentCatalogSettled: boolean
  runtimeEnvironmentCatalogHydrated: boolean
}): boolean =>
  s.startupWorktreeRefreshCompleted &&
  (s.runtimeEnvironmentCatalogSettled || s.runtimeEnvironmentCatalogHydrated)

function shouldWaitForHost(
  hasReq: boolean,
  envId: string | null,
  settled: boolean,
  readiness: HostReadiness,
  manual: boolean
): boolean {
  if (!hasReq) {
    return !settled || readiness === 'connecting'
  }
  if (manual || !envId || readiness === 'live') {
    return false
  }
  return (
    (readiness === 'connecting' || (!settled && !parseRelayedWslHostEnvironmentId(envId))) &&
    !hasRecentUserGestureFor(envId)
  )
}

const isHostLive = (envId: string): boolean =>
  isConnectedRuntimeHostState(
    runtimeHostConnectionStateForEntry(runtimeHostStatusEntry(readRuntimeStatuses(), envId))
  ) || useAppStore.getState().wslHostStatuses?.[envId]?.state === 'ready'

const readGrantRequest = (wt: string, file: string, root: string | null, env: string | null) => {
  const s = useAppStore.getState()
  const req = buildDocPreviewGrantRequestFromOwner(
    wt,
    file,
    root ?? s.getKnownWorktreeById(wt)?.path ?? null,
    env ?? runtimeEnvironmentIdOrLocalUnlessTwin(s, wt)
  )
  return { grantRequest: req, grantRequestKey: req ? docPreviewGrantRequestKey(req) : null }
}

function createRecoveryController(initial: Latest, onRequestCheck: () => void) {
  let latest = initial
  let contactAtLoadStart: RuntimeHostContact | null = null
  let pending: { docKey: string; confirmedRemote: boolean; passive: boolean } | null = null
  let httpStatus: number | null = null
  let navigationStarted = false
  const settle = (outcome: 'ok' | 'fail', key: string): void => {
    if (pending?.docKey !== key) {
      return
    }
    const { confirmedRemote } = pending
    pending = null
    if (confirmedRemote) {
      observeRemoteOutcome(outcome === 'ok' ? 'doc_preview_recover_ok' : 'doc_preview_recover_fail')
    }
  }
  return {
    syncLatest(next: Latest) {
      latest = next
    },
    resetForDocument(key: string) {
      pending = pending?.docKey === key ? pending : null
      contactAtLoadStart = null
    },
    markAutoRetry(key: string) {
      contactAtLoadStart = null
      pending = { docKey: key, confirmedRemote: true, passive: true }
    },
    hasContactRegained: (envId: string) =>
      contactAtLoadStart !== null && runtimeHostContactRegainedSince(contactAtLoadStart, envId),
    waitIfNeeded(awaiting: boolean, req: DocPreviewGrantLocation | null): boolean {
      const envId = req?.owner.kind === 'runtime' ? req.owner.environmentId : latest.ownerEnvId
      const readiness = envId
        ? selectHostReadiness(runtimeHostStatusEntry(readRuntimeStatuses(), envId))
        : 'other'
      const settled = isStartupSettled(useAppStore.getState())
      if (!awaiting && !shouldWaitForHost(req !== null, envId, settled, readiness, latest.manual)) {
        return false
      }
      const hasRemote = req?.owner.kind === 'runtime' || latest.ownerEnvId !== null
      pending = {
        docKey: latest.docKey,
        confirmedRemote:
          (pending?.docKey === latest.docKey && pending.confirmedRemote) || hasRemote,
        passive: true
      }
      if (!latest.needsReady) {
        onRequestCheck()
      }
      return true
    },
    beginMint(req: DocPreviewGrantLocation) {
      contactAtLoadStart = readRuntimeHostContact(req.owner.environmentId)
      httpStatus = null
      navigationStarted = false
      const sameDoc = pending?.docKey === latest.docKey
      if (latest.manual) {
        pending = sameDoc ? null : pending
        return { passive: false }
      }
      if (sameDoc && pending && req.owner.kind === 'runtime') {
        pending.confirmedRemote = true
      }
      return { passive: latest.source === 'auto-recovery' || Boolean(sameDoc && pending?.passive) }
    },
    noteNavigationStart(req: DocPreviewGrantLocation) {
      if (navigationStarted) {
        contactAtLoadStart = readRuntimeHostContact(req.owner.environmentId)
      }
      navigationStarted = true
      httpStatus = null
    },
    noteHttpStatus(code: number) {
      httpStatus = code
    },
    reloadWithContact(req: DocPreviewGrantLocation, reload: () => void) {
      contactAtLoadStart = readRuntimeHostContact(req.owner.environmentId)
      reload()
    },
    clearPending(key: string) {
      pending = pending?.docKey === key ? null : pending
    },
    settle,
    failLoad(key: string, setState: (s: PreviewState) => void) {
      setState('unavailable')
      settle('fail', key)
    },
    handleLoadStopped(
      key: string,
      setState: (s: PreviewState) => void,
      setFailureReason: (r: DocPreviewFileFailureReason) => void
    ): boolean {
      if (httpStatus === null || httpStatus < 400 || httpStatus === 403) {
        setState('ready')
        if (httpStatus !== 403) {
          settle('ok', key)
        }
        return false
      }
      if (httpStatus === 413) {
        setFailureReason('too-large')
      } else {
        setState('unavailable')
      }
      settle('fail', key)
      return true
    }
  }
}

export function useDocPreviewHostRecovery(
  previewId: string,
  doc: { worktreeId: string; filePath: string; runtimeEnvironmentId: string | null },
  opts: {
    worktreeRoot: string | null
    isActive: boolean
    grant: DocPreviewGrantHandle | null
    state: PreviewState
    failureReason: DocPreviewFileFailureReason | null
  }
) {
  const { worktreeId, filePath, runtimeEnvironmentId } = doc
  const { worktreeRoot, isActive, grant, state, failureReason } = opts
  const documentKey = `${worktreeId}\0${filePath}`
  const manualTargetKey = `${documentKey}\0${worktreeRoot ?? ''}\0${runtimeEnvironmentId ?? ''}`
  const needsFreshGrant = state === 'unavailable' || failureReason !== null
  const [remint, setRemint] = useState<Remint>({ count: 0, source: 'initial', targetKey: null })
  const [waitCheckCount, setWaitCheckCount] = useState(0)

  const { grantRequest, grantRequestKey } = useMemo(
    () => readGrantRequest(worktreeId, filePath, worktreeRoot, runtimeEnvironmentId),
    [filePath, runtimeEnvironmentId, worktreeId, worktreeRoot]
  )

  const ownerEnvId =
    grantRequest?.owner.kind === 'runtime' ? grantRequest.owner.environmentId : runtimeEnvironmentId
  const manual = remint.source === 'manual' && remint.targetKey === manualTargetKey
  const needsReady =
    Boolean(
      grant &&
      grantRequestKey &&
      grant.requestKey !== undefined &&
      grant.requestKey !== grantRequestKey
    ) ||
    (!grant && state === 'loading' && !failureReason)

  const startupSettled = useAppStoreFields(
    [
      'startupWorktreeRefreshCompleted',
      'runtimeEnvironmentCatalogSettled',
      'runtimeEnvironmentCatalogHydrated'
    ],
    isStartupSettled
  )
  const hostReadiness = useRuntimeHostStatusSelector(
    needsReady ? ownerEnvId : null,
    selectHostReadiness
  )
  const awaitingHost =
    needsReady &&
    shouldWaitForHost(grantRequestKey !== null, ownerEnvId, startupSettled, hostReadiness, manual)

  const latest: Latest = {
    docKey: documentKey,
    ownerEnvId,
    manual,
    needsReady,
    source: remint.source
  }
  const ref = useRef(createRecoveryController(latest, () => setWaitCheckCount((c) => c + 1)))
  useLayoutEffect(() => ref.current.syncLatest(latest))
  useEffect(() => ref.current.resetForDocument(documentKey), [documentKey])

  const canAutoRecover =
    isActive && grantRequestKey !== null && needsFreshGrant && failureReason !== 'too-large'
  useEffect(() => {
    if (!canAutoRecover || !ownerEnvId) {
      return
    }
    let retried = false
    const retryIfLive = (): void => {
      if (retried || !isHostLive(ownerEnvId)) {
        return
      }
      retried = true
      ref.current.markAutoRetry(documentKey)
      releaseDocPreviewGrant(previewId)
      setRemint((c) => ({ count: c.count + 1, source: 'auto-recovery', targetKey: null }))
    }
    const unsubscribe = subscribeRuntimeHostContactRegained(ownerEnvId, retryIfLive)
    if (ref.current.hasContactRegained(ownerEnvId)) {
      retryIfLive()
    }
    return unsubscribe
  }, [canAutoRecover, documentKey, ownerEnvId, previewId])

  const triggerManualRemint = useCallback(
    () => setRemint((c) => ({ count: c.count + 1, source: 'manual', targetKey: manualTargetKey })),
    [manualTargetKey]
  )
  const bumpRemint = useCallback(
    () => setRemint((c) => ({ count: c.count + 1, source: 'initial', targetKey: null })),
    []
  )

  return {
    documentKey,
    grantRequest,
    grantRequestKey,
    awaitingHost,
    remintCount: remint.count,
    loadTrigger: `${remint.count}:${waitCheckCount}`,
    triggerManualRemint,
    bumpRemint,
    ref
  }
}
