import { capturePtyControlTarget } from '../provider/control-target'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { SSH_PROVIDER_UNREGISTERED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { resolveRestoredPtyIncarnation } from '../provider/restored-shutdown'
import { isCurrentPtyExit, ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import {
  getProviderForPty,
  getPtySshConnectionId,
  resolvePtyExecutionHost
} from '../provider/registry'
import { delay, isPtyAlreadyGoneError } from '../provider/liveness'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import { publishSyntheticExit, type SyntheticExitDelivery } from './synthetic-exit'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  PtyExitProof,
  PtyRetirementWithoutProof
} from '../../../pty/process-retirement/pty-exit-proof'
import {
  isLegacyRelayBridgedPty,
  loadLegacyRelayBridge
} from '../../../ssh/legacy-relay/bridge/legacy-relay-bridge-loaded'

// Bounds the wait for an observed exit to reach the runtime record when the caller set no deadline.
export const OBSERVED_EXIT_RECORD_WAIT_MS = 10_000

export { publishSyntheticExit } from './synthetic-exit'

export type PtyRuntimeKillDeps = Pick<
  PtyRuntimeControllerDeps,
  | 'runtime'
  | 'store'
  | 'getLocalPtyProviderStartupPromise'
  | 'shutdownProviderAndDetectExit'
  | 'finishPtyShutdown'
  | 'retiredRejectedPtyIds'
> &
  SyntheticExitDelivery & { hasPendingExit?: (id: string, incarnationId?: string) => boolean }

/**
 * COMPAT(legacy-relay-bridge, revisit 2027-01-15): an older relay's shell stops through the
 * bridge, which retires its lease only on the relay's proof; tombstoning it here would orphan it.
 * Every stop route checks this first, before reading the (absent) SSH provider. A reversible stop
 * is refused: the bridge's recorded stop would outlive it and kill a shell the pane wakes back to.
 */
export function stopLegacyRelayBridgedPty(
  ptyId: string,
  connectionId: string | null,
  reversible = false,
  validateOwner?: () => void
): Promise<unknown> | null {
  if (!connectionId || !isLegacyRelayBridgedPty(ptyId)) {
    return null
  }
  return reversible
    ? Promise.reject(new Error('legacy_relay_bridged_pty_cannot_sleep'))
    : loadLegacyRelayBridge().then((bridge) => {
        validateOwner?.()
        return bridge.closeLegacyRelayPane(ptyId)
      })
}

export function killPtyFromRuntimeController(deps: PtyRuntimeKillDeps, ptyId: string): boolean {
  const { runtime, store, finishPtyShutdown, retiredRejectedPtyIds } = deps
  runtime?.markPtyStopRequested?.(ptyId)
  const connectionId = getPtySshConnectionId(ptyId)
  if (stopLegacyRelayBridgedPty(ptyId, connectionId)) {
    return true
  }
  // Close runtime tails but retain provider ownership so failed shutdown can be retried.
  const reportStopFailure = (err: unknown, incarnationId: string | undefined): void => {
    const msg = errorMessage(err)
    console.warn(`[pty] Failed to stop PTY ${ptyId}: ${msg}`)
    if (err instanceof TerminalSessionOwnerUnverifiedError) {
      runtime?.clearPtyStopRequest?.(ptyId)
      return
    }
    if (retiredRejectedPtyIds.has(ptyId)) {
      return
    }
    runtime?.onPtyExit(ptyId, -1, incarnationId)
  }
  const killWithCurrentProvider = (): boolean => {
    let provider: IPtyProvider
    try {
      provider = getProviderForPty(ptyId)
    } catch {
      if (connectionId) {
        // Detached SSH close must tombstone the lease so reconnect cannot revive a user-closed pane.
        const unproven = PtyRetirementWithoutProof.because(SSH_PROVIDER_UNREGISTERED_REASON)
        const incarnationId = finishPtyShutdown(ptyId, connectionId, store, unproven)
        publishSyntheticExit(deps, ptyId, -1, incarnationId, unproven)
      }
      runtime?.clearPtyStopRequest?.(ptyId)
      return false
    }
    let stoppingIncarnationId = ptyIncarnationById.get(ptyId)
    const current = capturePtyControlTarget(ptyId)
    const finish = (source: 'exit-observed' | 'shutdown-acknowledged' | 'absent'): void => {
      if (!current()) {
        return
      }
      if (deps.hasPendingExit?.(ptyId, stoppingIncarnationId)) {
        source = 'exit-observed'
      }
      const retired = retiredRejectedPtyIds.has(ptyId)
      const proof = PtyExitProof.from(source, stoppingIncarnationId)
      const incarnationId = finishPtyShutdown(ptyId, connectionId, store, proof)
      if (source !== 'exit-observed' && !retired) {
        publishSyntheticExit(deps, ptyId, -1, incarnationId, proof)
      }
    }
    // The synchronous controller retains ownership until asynchronous shutdown settles.
    const shutdown = async () => {
      if (!ptyOwnership.has(ptyId)) {
        stoppingIncarnationId = await resolveRestoredPtyIncarnation(provider, ptyId, store)
        if (!current()) {
          return
        }
      }
      const observed = await deps.shutdownProviderAndDetectExit(provider, ptyId, {
        immediate: false,
        expectedIncarnationId: stoppingIncarnationId
      })
      finish(observed ? 'exit-observed' : 'shutdown-acknowledged')
    }
    void shutdown().catch((err) => {
      if (isPtyAlreadyGoneError(err)) {
        finish('absent')
      } else if (current()) {
        reportStopFailure(err, stoppingIncarnationId)
      }
    })
    return true
  }
  const killedIncarnationId = ptyIncarnationById.get(ptyId)
  const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
  if (startupPromise) {
    const current = capturePtyControlTarget(ptyId, startupPromise)
    // Select after daemon handoff; fallback shutdown can falsely succeed while orphaning a daemon PTY.
    void startupPromise
      .then(() => current() && killWithCurrentProvider())
      .catch((err) => current() && reportStopFailure(err, killedIncarnationId))
    return true
  }
  return killWithCurrentProvider()
}

export function retireRejectedPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  stopConfirmed: boolean,
  incarnationId: string | undefined
): void {
  const { runtime, store, rememberRetiredRejectedPty, finishPtyShutdown } = deps
  // A same-id respawn owns the record now; this verdict is about the rejected incarnation only.
  if (!isCurrentPtyExit({ id: ptyId, incarnationId })) {
    return
  }
  rememberRetiredRejectedPty(ptyId)
  if (!stopConfirmed) {
    const unproven = PtyRetirementWithoutProof.because(
      'a follow-up stop was issued but its outcome could not be verified'
    )
    if (!ptyOwnership.has(ptyId)) {
      runtime?.markPtyLivenessUnverifiable?.(ptyId, unproven.unverifiableReason)
      return
    }
    publishSyntheticExit(deps, ptyId, -1, incarnationId, unproven)
    return
  }
  // Avoid duplicate renderer exits, but finalize runtime exit so a permanently closed SSH pane is not preserved.
  if (!ptyOwnership.has(ptyId)) {
    runtime?.onPtyExit(ptyId, 0, incarnationId)
    return
  }
  const proof = PtyExitProof.from('stop-confirmed', incarnationId)
  const connectionId = getPtySshConnectionId(ptyId)
  publishSyntheticExit(deps, ptyId, 0, finishPtyShutdown(ptyId, connectionId, store, proof), proof)
}

export function retireUnreachableSshPty(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  connectionId: string
): void {
  // Missing SSH provider cannot confirm remote exit; retain its tombstoned lease.
  const unproven = PtyRetirementWithoutProof.because(SSH_PROVIDER_UNREGISTERED_REASON)
  const incarnationId = deps.finishPtyShutdown(ptyId, connectionId, deps.store, unproven)
  publishSyntheticExit(deps, ptyId, -1, incarnationId, unproven)
}

export function stopLegacyRelayPtyAndWait(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  current: () => boolean,
  opts?: { keepHistory?: boolean; deadlineMs?: number }
): Promise<boolean> | null {
  if (!getPtySshConnectionId(ptyId) || !isLegacyRelayBridgedPty(ptyId)) {
    return null
  }
  // A reversible stop must not leave the bridge's durable stop behind.
  if (opts?.keepHistory) {
    return Promise.resolve(false)
  }
  const stoppingIncarnationId = ptyIncarnationById.get(ptyId)
  const deadline = opts?.deadlineMs ?? Date.now() + OBSERVED_EXIT_RECORD_WAIT_MS
  return loadLegacyRelayBridge().then(async ({ stopLegacyRelayPaneAndWait }) => {
    const { finishPtyShutdown, store } = deps
    if (!current()) {
      return false
    }
    const stopped = await Promise.race([
      stopLegacyRelayPaneAndWait(ptyId, deadline),
      delay(Math.max(1, deadline - Date.now())).then(() => null)
    ])
    if (stopped) {
      // The bridge retired the lease and holds no pane. An exit it saw already reached the runtime.
      const proof = PtyExitProof.from('absent', stoppingIncarnationId)
      const publishTo = stopped === 'reported' ? { ...deps, runtime: undefined } : deps
      publishSyntheticExit(publishTo, ptyId, 0, finishPtyShutdown(ptyId, null, store, proof), proof)
    }
    return stopped !== null
  })
}
