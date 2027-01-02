import { getProviderForPty } from '../../../../providers/pty/registry'
import { restartHoldsForHome } from './restart-holds'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  isHelperStopDone,
  type WorkerStopReceipt
} from '#shared/orchestration/workers/orchestration-worker-stop-receipt'
import { HostWakeFreeze } from './host-wake-freeze'
import { HostGatewayPause } from './host-gateway-pause'
import { listWakeHoldsForHome } from '../../db/federation/wake-hold-store'

type WakeFreezeRuntime = OrcaRuntimeService

const freezes = new WeakMap<WakeFreezeRuntime, HostWakeFreeze>()

/** The runtime's wake freeze, made and started on first use. */
export function runtimeHostWakeFreeze(runtime: WakeFreezeRuntime): HostWakeFreeze {
  let freeze = freezes.get(runtime)
  if (!freeze) {
    freeze = new HostWakeFreeze({
      db: () => {
        try {
          return runtime.parts.orchestration.getOrchestrationDb()
        } catch {
          return null
        }
      },
      resolvePty: (handle) => runtime.parts.records.resolveLeafForHandle(handle)?.ptyId ?? null,
      signalPty: async (ptyId, signal) => {
        await getProviderForPty(ptyId).sendSignal(ptyId, signal)
      },
      terminatePty: async (ptyId) => {
        const provider = getProviderForPty(ptyId)
        if ((await provider.probePtyLiveness?.(ptyId)) === false) {
          return true
        }
        // Immediate: every process group is killed outright, which needs no resume first.
        await provider.shutdown(ptyId, { immediate: true })
        // Gone only when the provider says so; an unknown answer is tried again.
        return (await provider.probePtyLiveness?.(ptyId)) === false
      },
      stopSuperseded: async (dispatchId) => {
        const { stopWorkerAndHelpers } =
          await import('../../../rpc/methods/orchestration/worker/worker-stop')
        const stop = await stopWorkerAndHelpers(runtime, dispatchId, undefined)
        return isConfirmedStop(stop)
      }
    })
    freeze.start()
    freezes.set(runtime, freeze)
  }
  return freeze
}

/** The holds status reports to one home: only work in Runs it coordinates here, none to anyone else. */
export function runtimeWakeHolds(
  runtime: WakeFreezeRuntime,
  callerFingerprint: string | undefined
): { dispatchId: string; wokeAt: string }[] {
  // Work held after this host restarted is answered the same way, whether or not the freeze runs.
  const restarted = restartHoldsForHome(runtime.parts.orchestration, callerFingerprint)
  const freeze = freezes.get(runtime)
  const db =
    freeze && callerFingerprint ? runtime.parts.orchestration.getExistingOrchestrationDb() : null
  if (!freeze || !callerFingerprint || !db) {
    return restarted
  }
  freeze.holds()
  const woken = listWakeHoldsForHome(db, callerFingerprint).map((hold) => ({
    dispatchId: hold.dispatchId,
    wokeAt: hold.wokeAt
  }))
  return [...woken, ...restarted]
}

/** Stopped, its process exit proven, and every helper stopped, finished or kept open by the user. */
function isConfirmedStop(stop: WorkerStopReceipt): boolean {
  return (
    stop.state === 'stopped' &&
    stop.processAction !== 'unknown' &&
    !stop.helperStopError &&
    (stop.helpers ?? []).every(isHelperStopDone)
  )
}

const gatewayPauses = new WeakMap<WakeFreezeRuntime, HostGatewayPause>()

/** Starts the credential gateway check on a worker host whose only route out is the coordinator's gateway
 *  (ORCA_GATEWAY_HEALTH_URL); a host without one never pauses for it. */
export function runtimeHostGatewayPause(
  runtime: WakeFreezeRuntime,
  healthUrl = process.env.ORCA_GATEWAY_HEALTH_URL?.trim()
): HostGatewayPause | null {
  let pause = gatewayPauses.get(runtime)
  if (!pause) {
    pause = new HostGatewayPause({
      db: () => {
        try {
          return runtime.parts.orchestration.getOrchestrationDb()
        } catch {
          return null
        }
      },
      gatewayAnswers: async () => {
        if (!healthUrl) {
          return true
        }
        const response = await fetch(healthUrl, { signal: AbortSignal.timeout(3_000) })
        return response.ok
      },
      resolvePty: (handle) => runtime.parts.records.resolveLeafForHandle(handle)?.ptyId ?? null,
      signalPty: (ptyId, signal) => getProviderForPty(ptyId).sendSignal(ptyId, signal)
    })
    gatewayPauses.set(runtime, pause)
    if (healthUrl) {
      pause.start()
    } else {
      // No gateway configured (any more): pauses from an earlier configuration end, retried until drained;
      // wake holds are kept.
      pause.drain()
    }
  }
  return healthUrl ? pause : null
}

/** The fleet was turned off: the gateway check stops and its pauses end; the next start makes a new one. */
export function stopRuntimeHostGatewayPause(runtime: WakeFreezeRuntime): void {
  const pause = gatewayPauses.get(runtime)
  gatewayPauses.delete(runtime)
  pause?.stop()
  pause?.drain()
}

/** Whether this host paused its remote-owned work for a lost gateway; no ids, so any client may see it. */
export function runtimeGatewayPaused(runtime: WakeFreezeRuntime): boolean {
  return gatewayPauses.get(runtime)?.paused ?? false
}
