import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observeRemoteOutcome } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useAppStore } from '@/store/index'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { DocPreviewFileFailureReason } from '../../../../../shared/document-preview/doc-preview-scheme'
import {
  releaseDocPreviewGrant,
  type DocPreviewGrantHandle,
  type DocPreviewGrantLocation
} from './doc-preview-grants'
import {
  isEntryDocPreviewUrl,
  isHostLive,
  isStartupSettled,
  readGrantRequest,
  selectHostReadiness,
  shouldWaitForHost
} from './doc-preview-host-readiness'

type RemintSource = 'initial' | 'manual' | 'auto-recovery'
type PreviewState = 'loading' | 'ready' | 'unavailable' | 'crashed'
type Remint = { count: number; source: RemintSource; targetKey: string | null }
type Latest = {
  docKey: string
  ownerEnvId: string | null
  manual: boolean
  needsReady: boolean
  source: RemintSource
  startupSettled: boolean
}

function createRecoveryController(initial: Latest, onRequestCheck: () => void) {
  let latest = initial
  let contactAtLoadStart: RuntimeHostContact | null = null
  let pending: { docKey: string; ownerEnvId: string | null } | null = null
  let passiveDocKey: string | null = null
  let httpStatus: number | null = null
  let navigationStarted = false
  const settle = (outcome: 'ok' | 'fail', key: string): void => {
    if (pending?.docKey !== key) {
      return
    }
    const { ownerEnvId } = pending
    pending = null
    if (ownerEnvId !== null && ownerEnvId === latest.ownerEnvId) {
      observeRemoteOutcome(outcome === 'ok' ? 'doc_preview_recover_ok' : 'doc_preview_recover_fail')
    }
  }
  return {
    syncLatest(next: Latest) {
      if (
        pending &&
        pending.docKey === next.docKey &&
        pending.ownerEnvId !== null &&
        next.ownerEnvId !== pending.ownerEnvId
      ) {
        pending = null
      }
      latest = next
    },
    resetForDocument(key: string) {
      pending = pending?.docKey === key ? pending : null
      passiveDocKey = passiveDocKey === key ? passiveDocKey : null
      contactAtLoadStart = null
    },
    clearPassive(key: string) {
      passiveDocKey = passiveDocKey === key ? null : passiveDocKey
    },
    markAutoRetry(key: string, ownerEnvId: string) {
      contactAtLoadStart = null
      pending = { docKey: key, ownerEnvId }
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
      const sameEpisode =
        pending?.docKey === latest.docKey &&
        (pending.ownerEnvId === null || pending.ownerEnvId === envId)
      pending = {
        docKey: latest.docKey,
        ownerEnvId: sameEpisode ? (pending?.ownerEnvId ?? envId) : envId
      }
      passiveDocKey = latest.docKey
      if (!latest.needsReady) {
        onRequestCheck()
      }
      return true
    },
    beginMint(req: DocPreviewGrantLocation, startupSettled = latest.startupSettled) {
      contactAtLoadStart = readRuntimeHostContact(req.owner.environmentId)
      httpStatus = null
      navigationStarted = false
      const sameDoc = pending?.docKey === latest.docKey
      const hasPassiveIntent = passiveDocKey === latest.docKey
      if (hasPassiveIntent) {
        passiveDocKey = null
      }
      if (latest.manual) {
        pending = sameDoc ? null : pending
        return { passive: false }
      }
      if (sameDoc && pending) {
        if (pending.ownerEnvId === null) {
          pending.ownerEnvId = req.owner.environmentId
        } else if (pending.ownerEnvId !== req.owner.environmentId) {
          pending = null
        }
      }
      return {
        passive:
          latest.source === 'auto-recovery' ||
          (!startupSettled && latest.source === 'initial') ||
          hasPassiveIntent
      }
    },
    noteNavigationStart(req: DocPreviewGrantLocation, url: string, entryUrl: string) {
      if (navigationStarted) {
        contactAtLoadStart = readRuntimeHostContact(req.owner.environmentId)
      }
      navigationStarted = true
      httpStatus = null
      if (!isEntryDocPreviewUrl(url, entryUrl)) {
        pending = null
      }
    },
    noteHttpStatus(code: number, url: string, entryUrl: string) {
      httpStatus = isEntryDocPreviewUrl(url, entryUrl) ? code : null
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
    source: remint.source,
    startupSettled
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
      ref.current.markAutoRetry(documentKey, ownerEnvId)
      releaseDocPreviewGrant(previewId)
      setRemint((c) => ({ count: c.count + 1, source: 'auto-recovery', targetKey: null }))
    }
    const unsubscribe = subscribeRuntimeHostContactRegained(ownerEnvId, retryIfLive)
    if (ref.current.hasContactRegained(ownerEnvId)) {
      retryIfLive()
    }
    return unsubscribe
  }, [canAutoRecover, documentKey, ownerEnvId, previewId])

  const triggerManualRemint = useCallback(() => {
    ref.current.clearPassive(documentKey)
    setRemint((c) => ({ count: c.count + 1, source: 'manual', targetKey: manualTargetKey }))
  }, [documentKey, manualTargetKey])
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
