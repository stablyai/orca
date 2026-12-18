import { shutdownPtyTarget } from '../provider/shutdown-detect'
import { beginPtyStop } from '../../../runtime/terminal/stop/pty-stop-attempt'
import { TerminalSessionOwnerUnverifiedError } from '../../../daemon/protocol/daemon-errors'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  getProviderForPty,
  getPtySshConnectionId,
  resolvePtyExecutionHost
} from '../provider/registry'
import {
  KEEP_HISTORY_STOP_POLL_MS,
  KEEP_HISTORY_STOP_SETTLE_MS
} from '../delivery/visibility-state'
import type { PtyRuntimeControllerDeps } from './controller-deps'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  OBSERVED_EXIT_RECORD_WAIT_MS,
  legacyRelayStopForPty,
  retireUnreachableSshPty
} from './kill'
import { publishSyntheticExit } from './synthetic-exit'
import { ptyIncarnationById } from '../provider/ownership-state'
import { PtyExitProof } from '../../../pty/process-retirement/pty-exit-proof'

/** Reversible stops must not leave durable kill orders that could destroy a later-woken pane; return failure for retry. */
export async function stopAndWaitPtyFromRuntimeController(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  opts?: { keepHistory?: boolean; deadlineMs?: number }
): Promise<boolean> {
  const startupPromise = deps.getLocalPtyProviderStartupPromise(resolvePtyExecutionHost(ptyId))
  const { current, release } = deps.inputQueue.watchControl(ptyId, startupPromise)
  const settle = beginPtyStop(deps.runtime, ptyId)
  const relay = stopLegacyRelayPtyAndWait(deps, ptyId, current, opts)
  let stopped = false
  try {
    stopped = await (relay ?? stopAndWaitPty(deps, ptyId, current, startupPromise, opts))
    return stopped
  } finally {
    release()
    // A final relay stop remains owed until the relay proves it.
    settle(stopped || (!!relay && !opts?.keepHistory))
  }
}

async function stopAndWaitPty(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  current: () => boolean,
  startupPromise: Promise<void> | undefined,
  opts?: { keepHistory?: boolean; deadlineMs?: number }
): Promise<boolean> {
  const { runtime } = deps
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
  if (!current() || (deadlineMs !== undefined && Date.now() >= deadlineMs)) {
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
  let result
  try {
    result = await shutdownPtyTarget(
      deps,
      provider,
      ptyId,
      connectionId,
      {
        immediate: true,
        keepHistory: opts?.keepHistory ?? false,
        deadlineMs,
        validateOwner() {
          if (!current()) {
            throw new TerminalSessionOwnerUnverifiedError(ptyId)
          }
        }
      },
      async (observed) => {
        const stopped = await verifyPtyStopped(provider, ptyId, opts, observed)
        if (!stopped && current()) {
          runtime?.markPtyLivenessLive?.(ptyId)
        }
        return stopped
      }
    )
  } catch (err) {
    console.warn(`[pty] Failed to stop PTY ${ptyId}: ${errorMessage(err)}`)
    return false
  }
  if (result === 'observed') {
    // SSH exit records follow output drain; wait before returning a verdict consumers can read.
    const waitUntil = Math.min(deadlineMs ?? Infinity, Date.now() + OBSERVED_EXIT_RECORD_WAIT_MS)
    await runtime?.waitForPtyExitRecord?.(ptyId, waitUntil - Date.now())
  }
  return result !== 'failed'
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

function stopLegacyRelayPtyAndWait(
  deps: PtyRuntimeControllerDeps,
  ptyId: string,
  current: () => boolean,
  opts?: { keepHistory?: boolean; deadlineMs?: number }
): Promise<boolean> | null {
  const loadStop = legacyRelayStopForPty(ptyId)
  if (!loadStop) {
    return null
  }
  // A reversible stop must not leave the bridge's durable stop behind.
  if (opts?.keepHistory) {
    return Promise.resolve(false)
  }
  const stoppingIncarnationId = ptyIncarnationById.get(ptyId)
  const deadline = opts?.deadlineMs ?? Date.now() + OBSERVED_EXIT_RECORD_WAIT_MS
  return loadStop().then(async (stopLegacyRelayPaneAndWait) => {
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

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') {
      timer.unref()
    }
  })
}
