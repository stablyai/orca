import { resolveRestoredPtyIncarnation } from '../provider/restored-shutdown'
import { capturePtyControlTarget } from '../provider/control-target'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { ptyOwnership, ptyIncarnationById } from '../provider/ownership-state'
import {
  getProviderForPty,
  getPtySshConnectionId,
  resolvePtyExecutionHost
} from '../provider/registry'
import {
  KEEP_HISTORY_STOP_POLL_MS,
  KEEP_HISTORY_STOP_SETTLE_MS
} from '../delivery/visibility-state'
import { isPtyAlreadyGoneError, delay } from '../provider/liveness'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { publishSyntheticExit } from './synthetic-exit'
import { errorMessage } from '../../../../shared/errors/error-message'
import { PtyExitProof } from '../../../pty/process-retirement/pty-exit-proof'
import {
  OBSERVED_EXIT_RECORD_WAIT_MS,
  retireUnreachableSshPty,
  stopLegacyRelayPtyAndWait
} from './kill'

/** Reversible stops must not leave durable kill orders that could destroy a later-woken pane; return failure for retry. */
export async function stopAndWaitPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  opts?: { keepHistory?: boolean; deadlineMs?: number }
): Promise<boolean> {
  const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
  const current = capturePtyControlTarget(ptyId, startupPromise)
  deps.runtime?.markPtyStopRequested?.(ptyId)
  const relay = stopLegacyRelayPtyAndWait(deps, ptyId, current, opts)
  let stopped = false
  try {
    stopped = await (relay ?? stopAndWaitPty(deps, ptyId, current, startupPromise, opts))
    return stopped
  } finally {
    // A final relay stop remains owed until the relay proves it.
    if (!stopped && (!relay || opts?.keepHistory) && current()) {
      // Refused, failed or thrown: the process may run on, so it must not read as closing.
      deps.runtime?.clearPtyStopRequest?.(ptyId)
    }
  }
}

async function stopAndWaitPty(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  current: () => boolean,
  startupPromise: Promise<void> | undefined,
  opts?: { keepHistory?: boolean; deadlineMs?: number }
): Promise<boolean> {
  const { runtime, store, finishPtyShutdown } = deps
  const connectionId = getPtySshConnectionId(ptyId)
  // Share one absolute teardown deadline across sequential awaits and RPC leaves.
  const deadlineMs = opts?.deadlineMs
  if (startupPromise) {
    // Resolve the provider only after startup; fallback cannot prove daemon teardown.
    if (deadlineMs !== undefined) {
      // Bound startup by teardown budget rather than the longer fail-open startup cap.
      const won = await Promise.race([
        // Rejected startup fails closed and must not leave an unhandled losing promise.
        startupPromise.then(
          () => true,
          () => false
        ),
        delay(Math.max(1, deadlineMs - Date.now())).then(() => false)
      ])
      if (!won) {
        return false
      }
    } else {
      await startupPromise
    }
  }
  if (!current()) {
    return false
  }
  let provider: IPtyProvider
  try {
    provider = getProviderForPty(ptyId)
  } catch {
    if (connectionId) {
      retireUnreachableSshPty(deps, ptyId, connectionId)
    }
    return false
  }
  let stoppingIncarnationId = ptyIncarnationById.get(ptyId)
  const retiring = capturePtyControlTarget(ptyId)
  let providerExitObserved = false
  try {
    if (!ptyOwnership.has(ptyId)) {
      stoppingIncarnationId = await resolveRestoredPtyIncarnation(
        provider,
        ptyId,
        store,
        deadlineMs
      )
      if (!retiring()) {
        return false
      }
    }
    providerExitObserved = await deps.shutdownProviderAndDetectExit(provider, ptyId, {
      immediate: true,
      expectedIncarnationId: stoppingIncarnationId,
      keepHistory: opts?.keepHistory ?? false,
      deadlineMs
    })
  } catch (err) {
    if (!isPtyAlreadyGoneError(err)) {
      console.warn(`[pty] Failed to stop PTY ${ptyId}: ${errorMessage(err)}`)
      return false
    }
  }
  try {
    if (!(await verifyPtyStopped(provider, ptyId, opts, providerExitObserved))) {
      if (current()) {
        runtime?.markPtyLivenessLive?.(ptyId)
      }
      return false
    }
  } catch (err) {
    console.warn(`[pty] Failed to verify PTY ${ptyId} stopped: ${errorMessage(err)}`)
    return false
  }
  const proof = PtyExitProof.from(
    providerExitObserved ? 'exit-observed' : 'absent',
    stoppingIncarnationId
  )
  const incarnationId = retiring() ? finishPtyShutdown(ptyId, connectionId, store, proof) : null
  if (!providerExitObserved) {
    // Fresh owning-provider absence proves exit even if its event was missed.
    publishSyntheticExit(deps, ptyId, 0, incarnationId, proof)
  } else {
    // SSH exit records follow output drain; wait before returning a verdict consumers can read.
    const waitUntil = Math.min(deadlineMs ?? Infinity, Date.now() + OBSERVED_EXIT_RECORD_WAIT_MS)
    await runtime?.waitForPtyExitRecord?.(ptyId, waitUntil - Date.now())
  }
  return true
}

async function isProviderPtyLive(
  provider: IPtyProvider,
  ptyId: string,
  deadlineMs?: number
): Promise<boolean> {
  // Share the teardown deadline with the liveness RPC; other callers retain provider defaults.
  return (await provider.listProcesses({ deadlineMs, ptyIds: [ptyId] })).some(
    (session) => session.id === ptyId
  )
}

async function verifyPtyStopped(
  provider: IPtyProvider,
  ptyId: string,
  opts: { keepHistory?: boolean; deadlineMs?: number } | undefined,
  exitObserved = false
): Promise<boolean> {
  if (await isProviderPtyLive(provider, ptyId, opts?.deadlineMs)) {
    return false
  }
  // Observed exit already proves this incarnation stopped; polling guards only unobserved stops.
  if (!opts?.keepHistory || exitObserved) {
    return true
  }
  const settleDeadline = Date.now() + KEEP_HISTORY_STOP_SETTLE_MS
  // Polling must remain within the caller's absolute teardown deadline.
  const deadline =
    opts.deadlineMs !== undefined ? Math.min(settleDeadline, opts.deadlineMs) : settleDeadline
  while (Date.now() < deadline) {
    await delay(Math.min(KEEP_HISTORY_STOP_POLL_MS, deadline - Date.now()))
    if (Date.now() >= deadline) {
      break
    }
    if (await isProviderPtyLive(provider, ptyId, deadline)) {
      return false
    }
  }
  return true
}
