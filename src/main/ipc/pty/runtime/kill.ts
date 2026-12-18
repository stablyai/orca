import { savedPtyBinding } from '../provider/restored-shutdown'
import { capturePtyControlTarget } from '../provider/control-target'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { SSH_PROVIDER_UNREGISTERED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { shutdownPtyTarget } from '../provider/shutdown-detect'
import { beginPtyStop } from '../../../runtime/terminal/stop/pty-stop-attempt'
import { isCurrentPtyExit, ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import {
  getProviderForPty,
  getPtySshConnectionId,
  resolvePtyExecutionHost,
  tryGetProviderForPty
} from '../provider/registry'
import { delay } from '../provider/liveness'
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
  return dispatchKill(deps, ptyId) !== false
}

export async function stopForReplacement(
  deps: PtyRuntimeKillDeps,
  ptyId: string,
  current: () => boolean
): Promise<boolean> {
  return dispatchKill(deps, ptyId, current)
}

function dispatchKill(
  deps: PtyRuntimeKillDeps,
  ptyId: string,
  paneCurrent?: () => boolean
): false | Promise<boolean> {
  const { runtime, store, finishPtyShutdown, retiredRejectedPtyIds } = deps
  const connectionId = getPtySshConnectionId(ptyId)
  const saved = connectionId ? undefined : savedPtyBinding(ptyId, store)
  const incarnation = ptyIncarnationById.get(ptyId)
  const supported = () => {
    if (connectionId !== null) {
      return true
    }
    const support = tryGetProviderForPty(ptyId)?.supportsGracefulFencedShutdown?.(
      ptyId,
      incarnation ?? saved?.incarnationId
    )
    // Only replacement awaits the router's final check on the resolved owner.
    return support === null ? !!paneCurrent : support !== false
  }
  const startup = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
  if (saved === null || (!startup && !supported())) {
    return false
  }
  const current = capturePtyControlTarget(ptyId, startup, store)
  const validateOwner = () => {
    if (!current() || paneCurrent?.() === false) {
      throw new TerminalSessionOwnerUnverifiedError(ptyId)
    }
  }
  const settle = beginPtyStop(runtime, ptyId)
  const complete = (stopped: boolean) => {
    settle(stopped)
    return stopped
  }
  const reportStopFailure = (err: unknown): false => {
    settle(false)
    if (current()) {
      console.warn(`[pty] Failed to stop PTY ${ptyId}: ${errorMessage(err)}`)
      if (
        !paneCurrent &&
        !(err instanceof TerminalSessionOwnerUnverifiedError) &&
        !retiredRejectedPtyIds.has(ptyId)
      ) {
        runtime?.onPtyExit(ptyId, -1, incarnation)
      }
    }
    return false
  }
  const relay = stopLegacyRelayBridgedPty(ptyId, connectionId, false, validateOwner)
  if (relay) {
    return relay.then(() => complete(true), reportStopFailure)
  }
  const killWithCurrentProvider = (): false | Promise<boolean> => {
    let provider: IPtyProvider
    try {
      provider = getProviderForPty(ptyId)
    } catch {
      if (connectionId && !paneCurrent) {
        // Detached SSH close must tombstone the lease so reconnect cannot revive a user-closed pane.
        const unproven = PtyRetirementWithoutProof.because(SSH_PROVIDER_UNREGISTERED_REASON)
        const incarnationId = finishPtyShutdown(ptyId, connectionId, store, unproven)
        publishSyntheticExit(deps, ptyId, -1, incarnationId, unproven)
      }
      settle(false)
      return false
    }
    return shutdownPtyTarget(deps, provider, ptyId, connectionId, {
      immediate: false,
      validateOwner
    }).then((result) => complete(result !== 'failed'), reportStopFailure)
  }
  return startup
    ? startup
        .then(() => (current() && supported() ? killWithCurrentProvider() : complete(false)))
        .catch(reportStopFailure)
    : killWithCurrentProvider()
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
