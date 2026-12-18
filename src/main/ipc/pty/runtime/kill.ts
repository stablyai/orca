import { hasAttachedPtyIdentity, savedPtyBinding } from '../provider/restored-shutdown'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { SSH_PROVIDER_UNREGISTERED_REASON } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { shutdownPtyTarget } from '../provider/shutdown-detect'
import { beginPtyStop } from '../../../runtime/terminal/stop/pty-stop-attempt'
import { ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import {
  getProviderForPty,
  getPtySshConnectionId,
  resolvePtyExecutionHost,
  tryGetProviderForPty
} from '../provider/registry'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import { publishSyntheticExit, type SyntheticExitDelivery } from './synthetic-exit'
import { errorMessage } from '../../../../shared/errors/error-message'
import { PtyRetirementWithoutProof } from '../../../pty/process-retirement/pty-exit-proof'
import {
  isLegacyRelayBridgedPty,
  loadLegacyRelayBridge
} from '../../../ssh/legacy-relay/bridge/legacy-relay-bridge-loaded'

// Bounds the wait for an observed exit to reach the runtime record when the caller set no deadline.
export const OBSERVED_EXIT_RECORD_WAIT_MS = 10_000

export { publishSyntheticExit } from './synthetic-exit'

export type PtyRuntimeKillDeps = Pick<
  PtyRuntimeControllerDeps,
  | 'inputQueue'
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

export async function stopIfCurrent(
  deps: PtyRuntimeKillDeps,
  ptyId: string,
  current: () => boolean,
  expectedIncarnationId?: string
): Promise<boolean> {
  return dispatchKill(deps, ptyId, current, expectedIncarnationId)
}

function dispatchKill(
  deps: PtyRuntimeKillDeps,
  ptyId: string,
  paneCurrent?: () => boolean,
  expectedIncarnationId?: string
): false | Promise<boolean> {
  const { runtime, store, finishPtyShutdown, retiredRejectedPtyIds } = deps
  const connectionId = getPtySshConnectionId(ptyId)
  const saved = connectionId ? undefined : savedPtyBinding(ptyId, store)
  const incarnation = ptyIncarnationById.get(ptyId)
  const canStopAttached = () => {
    const provider = tryGetProviderForPty(ptyId)
    return (
      !!paneCurrent &&
      !!incarnation &&
      expectedIncarnationId === incarnation &&
      hasAttachedPtyIdentity(ptyId) &&
      provider?.getPtyRoute?.(ptyId)?.incarnationId === incarnation &&
      provider.supportsFencedTermination?.(ptyId) === true
    )
  }
  const supported = () => {
    if (connectionId !== null) {
      return true
    }
    const support = tryGetProviderForPty(ptyId)?.supportsGracefulFencedShutdown?.(
      ptyId,
      expectedIncarnationId ?? incarnation ?? saved?.incarnationId
    )
    // Only callers awaiting the stop can handle a refusal after owner resolution.
    return support === null ? !!paneCurrent : support !== false || canStopAttached()
  }
  const startup = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
  if (saved === null || (!startup && !supported())) {
    return false
  }
  const { current, release } = deps.inputQueue.watchControl(ptyId, startup)
  const validateOwner = () => {
    if (!current() || paneCurrent?.() === false) {
      throw new TerminalSessionOwnerUnverifiedError(ptyId)
    }
  }
  const settle = beginPtyStop(runtime, ptyId)
  const complete = (stopped: boolean) => {
    release()
    settle(stopped)
    return stopped
  }
  const reportStopFailure = (err: unknown): false => {
    const valid = current()
    complete(false)
    if (valid) {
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
      complete(false)
      return false
    }
    return shutdownPtyTarget(deps, provider, ptyId, connectionId, {
      immediate: false,
      ...(canStopAttached() ? { allowAttachedGracefulShutdown: true } : {}),
      expectedIncarnationId,
      validateOwner
    }).then((result) => complete(result !== 'failed'), reportStopFailure)
  }
  return startup
    ? startup
        .then(() => (current() && supported() ? killWithCurrentProvider() : complete(false)))
        .catch(reportStopFailure)
    : killWithCurrentProvider()
}

export function markRejectedPtyStopUnconfirmed(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  incarnationId: string | undefined
): void {
  const unproven = PtyRetirementWithoutProof.because(
    'a follow-up stop was issued but its outcome could not be verified'
  )
  if (!ptyOwnership.has(ptyId)) {
    deps.runtime?.markPtyLivenessUnverifiable?.(ptyId, unproven.unverifiableReason)
    return
  }
  publishSyntheticExit(deps, ptyId, -1, incarnationId, unproven)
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

export function legacyRelayStopForPty(ptyId: string) {
  if (!getPtySshConnectionId(ptyId) || !isLegacyRelayBridgedPty(ptyId)) {
    return null
  }
  return async () => (await loadLegacyRelayBridge()).stopLegacyRelayPaneAndWait
}
