import { shouldEqualizeTerminalSplits } from '@/lib/terminal/layout/terminal-split-preference'
import { notePaneStartedOnServer } from '../../../store/terminals/tabs/creation/pane-start-owner'
import { toast } from 'sonner'
import type { TerminalPaneSplitSource } from '../../../../../shared/feature-education/feature-education-telemetry'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeTerminalSplit } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  isWebRuntimeSessionActive
} from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import {
  beginWebRuntimeSplitFocusRequest,
  captureWebRuntimeSplitFocusTarget,
  finishWebRuntimeSplitFocusRequest,
  focusSplitWebRuntimeTerminalPane,
  type WebRuntimeSplitSource
} from './web-runtime-split-focus'
import { expectOwnSplitPane } from '../../workspace-layout/intents/layout-owner-pane-intents'

const pendingWebRuntimeSplitMirrorTelemetry = new Map<string, Set<string>>()

const WEB_RUNTIME_SPLIT_MIRROR_SUPPRESSION_TTL_MS = 30_000

let pendingWebRuntimeSplitMirrorTelemetryId = 0

export function splitWebRuntimeTerminal(
  ptyId: string | null | undefined,
  direction: 'horizontal' | 'vertical',
  telemetrySource: TerminalPaneSplitSource,
  onEqualized: () => void,
  source?: WebRuntimeSplitSource
): boolean {
  if (!ptyId) {
    return false
  }
  const remote = parseRemoteRuntimePtyId(ptyId)
  const environmentId = remote?.environmentId?.trim()
  if (!remote || !environmentId || !isWebRuntimeSessionActive(environmentId)) {
    return false
  }

  // Split on the host pane; local splits mint web-only panes the host mirrors as separate tabs.
  const pendingMirrorSuppressionId = reservePendingWebRuntimeSplitMirrorTelemetry(ptyId, direction)
  const releasePendingMirrorSuppression = schedulePendingWebRuntimeSplitMirrorTelemetryRelease(
    ptyId,
    direction,
    pendingMirrorSuppressionId
  )
  const equalize = shouldEqualizeTerminalSplits()
  const intentOwner = captureWebSessionIntentOwner(environmentId)
  const focusTarget = source ? captureWebRuntimeSplitFocusTarget(ptyId, source) : null
  // Advance the fence for every source-bearing gesture, even when its pane metadata is stale.
  const focusRequest = source
    ? beginWebRuntimeSplitFocusRequest(intentOwner, source.worktreeId)
    : null
  const settleOwnSplit = source ? expectOwnSplitPane(source.tabId, source.leafId) : null
  void captureRuntimeEnvironmentCall(
    environmentId,
    intentOwner.pairingRevision
  )({
    method: 'terminal.split',
    params: {
      terminal: remote.handle,
      direction,
      equalize,
      telemetrySource
    },
    timeoutMs: 15_000
  })
    .then(async (response) => {
      const result = unwrapRuntimeRpcResult(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: terminal.split returns RuntimeTerminalSplit plus optional frameSeq from defineLayoutWriteMethod.
        response as RuntimeRpcResponse<{ split: RuntimeTerminalSplit; frameSeq?: number }>
      )
      if (equalize && result?.split) {
        onEqualized()
      }
      notePaneStartedOnServer(result?.split?.leafId)
      settleOwnSplit?.(result?.split?.leafId)
      await focusSplitWebRuntimeTerminalPane(
        intentOwner,
        focusTarget,
        focusRequest,
        result?.split,
        result?.frameSeq
      )
    })
    .catch((error) => {
      settleOwnSplit?.()
      releasePendingMirrorSuppression()
      const message = errorMessage(error)
      // Report failed splits visibly or the requested pane silently never appears.
      toast.error(message)
      console.warn('[web-runtime-session] failed to split terminal:', message)
    })
    .finally(() => finishWebRuntimeSplitFocusRequest(focusRequest))
  return true
}

export function consumePendingWebRuntimeSplitMirrorTelemetry(
  sourcePtyId: string | null | undefined,
  direction: 'horizontal' | 'vertical'
): boolean {
  if (!sourcePtyId) {
    return false
  }
  const key = getPendingWebRuntimeSplitMirrorTelemetryKey(sourcePtyId, direction)
  const ids = pendingWebRuntimeSplitMirrorTelemetry.get(key)
  const id = ids?.values().next().value
  if (!ids || !id) {
    return false
  }
  ids.delete(id)
  if (ids.size === 0) {
    pendingWebRuntimeSplitMirrorTelemetry.delete(key)
  }
  return true
}

function reservePendingWebRuntimeSplitMirrorTelemetry(
  sourcePtyId: string,
  direction: 'horizontal' | 'vertical'
): string {
  const id = String(++pendingWebRuntimeSplitMirrorTelemetryId)
  const key = getPendingWebRuntimeSplitMirrorTelemetryKey(sourcePtyId, direction)
  const ids = pendingWebRuntimeSplitMirrorTelemetry.get(key) ?? new Set<string>()
  ids.add(id)
  pendingWebRuntimeSplitMirrorTelemetry.set(key, ids)
  return id
}

function schedulePendingWebRuntimeSplitMirrorTelemetryRelease(
  sourcePtyId: string,
  direction: 'horizontal' | 'vertical',
  id: string
): () => void {
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    releasePendingWebRuntimeSplitMirrorTelemetry(sourcePtyId, direction, id)
  }
  const timeout = globalThis.setTimeout(release, WEB_RUNTIME_SPLIT_MIRROR_SUPPRESSION_TTL_MS)
  return () => {
    globalThis.clearTimeout(timeout)
    release()
  }
}

function releasePendingWebRuntimeSplitMirrorTelemetry(
  sourcePtyId: string,
  direction: 'horizontal' | 'vertical',
  id: string
): void {
  const key = getPendingWebRuntimeSplitMirrorTelemetryKey(sourcePtyId, direction)
  const ids = pendingWebRuntimeSplitMirrorTelemetry.get(key)
  if (!ids) {
    return
  }
  ids.delete(id)
  if (ids.size === 0) {
    pendingWebRuntimeSplitMirrorTelemetry.delete(key)
  }
}

function getPendingWebRuntimeSplitMirrorTelemetryKey(
  sourcePtyId: string,
  direction: 'horizontal' | 'vertical'
): string {
  return `${direction}:${sourcePtyId}`
}
