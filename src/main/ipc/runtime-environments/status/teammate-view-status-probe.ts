// Stateless status.get runner for remote teammate-view environments: reuses the exact probe and
// verify steps, backoff, abort, and per-caller timeout of RuntimeHostStatusOwner without creating
// a status owner, scheduling background retries, or publishing host status snapshots.
import {
  getPreferredPairedRuntimeConnection,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  STATUS_PROBE_RETRY_DELAYS_MS,
  STATUS_REQUEST_TIMEOUT_MS
} from '../../../../shared/remote-runtime/host-status/runtime-host-status-owner'
import {
  runtimeHostStatusError,
  runtimeHostStatusFailure,
  type RuntimeHostStatusResponse
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewKeyOf } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import type { RuntimeEnvironmentStatusCheck } from './runtime-environment-status-owner'

export type TeammateViewProbeOptions = {
  timeoutMs?: number
  observeOnly?: true
  reconnect?: true
  force?: true
  signal?: AbortSignal
}

type ProbeWaiter = {
  resolve: (response: RuntimeHostStatusResponse) => void
  cleanup: () => void
}

type ProbeSlot = {
  failures: number
  nextProbeAt: number
  lastResponse: RuntimeHostStatusResponse | null
  hasActiveWaiter: boolean
  inFlight: { controller: AbortController } | null
  waiters: Set<ProbeWaiter>
}

export type TeammateViewStatusProbe = {
  probe: (
    userDataPath: string,
    environment: KnownRuntimeEnvironment,
    options?: TeammateViewProbeOptions
  ) => Promise<RuntimeHostStatusResponse>
  retire: (environmentId: string) => void
  environmentIds: () => string[]
  closeForBot: (botId: string) => void
}

let activeProbe: TeammateViewStatusProbe | null = null

export function setActiveTeammateViewStatusProbe(probe: TeammateViewStatusProbe): void {
  activeProbe = probe
}

export function probeTeammateViewStatus(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  options?: TeammateViewProbeOptions
): Promise<RuntimeHostStatusResponse> {
  if (!activeProbe) {
    throw new Error('Teammate view status probe is not initialized.')
  }
  return activeProbe.probe(userDataPath, environment, options)
}

export function closeTeammateViewConnectionsForBot(botId: string): void {
  activeProbe?.closeForBot(botId)
}

export function createTeammateViewStatusProbe(deps: {
  checkFor: (
    userDataPath: string,
    environment: KnownRuntimeEnvironment,
    pairedConnection: PairedRuntimeConnection
  ) => RuntimeEnvironmentStatusCheck
  isControlReady: (environmentId: string) => boolean
  closeConnection: (environmentId: string) => void
}): TeammateViewStatusProbe {
  const slots = new Map<string, ProbeSlot>()

  const probe: TeammateViewStatusProbe['probe'] = (userDataPath, environment, options = {}) => {
    if (options.signal?.aborted) {
      return Promise.reject(options.signal.reason)
    }
    let slot = slots.get(environment.id)
    if (!slot) {
      slot = {
        failures: 0,
        nextProbeAt: 0,
        lastResponse: null,
        hasActiveWaiter: false,
        inFlight: null,
        waiters: new Set()
      }
      slots.set(environment.id, slot)
    }
    if (!options.observeOnly) {
      slot.hasActiveWaiter = true
    }
    if (options.reconnect) {
      slot.failures = 0
      slot.nextProbeAt = 0
    }
    if (
      !options.force &&
      !slot.inFlight &&
      slot.lastResponse &&
      !slot.lastResponse.ok &&
      Date.now() < slot.nextProbeAt
    ) {
      return Promise.resolve(slot.lastResponse)
    }
    const currentSlot = slot
    const result = new Promise<RuntimeHostStatusResponse>((resolve, reject) => {
      const release = (): void => {
        waiter.cleanup()
        currentSlot.waiters.delete(waiter)
        if (currentSlot.waiters.size === 0 && currentSlot.inFlight) {
          const stale = currentSlot.inFlight
          currentSlot.inFlight = null
          stale.controller.abort()
        }
      }
      const abort = (): void => {
        release()
        reject(options.signal?.reason)
      }
      const timer = setTimeout(() => {
        release()
        resolve(
          runtimeHostStatusFailure(
            'runtime_unavailable',
            deps.isControlReady(environment.id)
              ? 'Status request timed out.'
              : 'Timed out waiting for the remote Orca runtime.'
          )
        )
      }, options.timeoutMs ?? STATUS_REQUEST_TIMEOUT_MS)
      const waiter: ProbeWaiter = {
        resolve,
        cleanup: () => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', abort)
        }
      }
      currentSlot.waiters.add(waiter)
      options.signal?.addEventListener('abort', abort, { once: true })
    })
    if (!currentSlot.inFlight) {
      const pairedConnection = getPreferredPairedRuntimeConnection(environment)
      const check = deps.checkFor(userDataPath, environment, pairedConnection)
      const controller = new AbortController()
      const run = { controller }
      currentSlot.inFlight = run
      void (async () => {
        let response: RuntimeHostStatusResponse
        try {
          response = await check.request(controller.signal)
        } catch (error) {
          response = runtimeHostStatusError(error)
          if (error instanceof TypeError || error instanceof SyntaxError) {
            console.error('Runtime status verification failed:', error)
            response = runtimeHostStatusFailure('invalid_runtime_response', error.message)
          }
        }
        if (currentSlot.inFlight !== run) {
          return
        }
        currentSlot.inFlight = null
        currentSlot.lastResponse = response
        const active = currentSlot.hasActiveWaiter
        currentSlot.hasActiveWaiter = false
        if (response.ok) {
          currentSlot.failures = 0
          currentSlot.nextProbeAt = 0
          check.verified(response, active)
        } else {
          currentSlot.nextProbeAt =
            Date.now() +
            STATUS_PROBE_RETRY_DELAYS_MS[
              Math.min(currentSlot.failures++, STATUS_PROBE_RETRY_DELAYS_MS.length - 1)
            ]
        }
        for (const waiter of currentSlot.waiters) {
          waiter.cleanup()
          waiter.resolve(response)
        }
        currentSlot.waiters.clear()
      })()
    }
    return result
  }

  const retire = (environmentId: string): void => {
    const slot = slots.get(environmentId)
    if (!slot) {
      return
    }
    slots.delete(environmentId)
    slot.inFlight?.controller.abort()
    slot.inFlight = null
    const retired = runtimeHostStatusFailure(
      'runtime_manually_disconnected',
      'Runtime environment was disconnected or replaced.'
    )
    for (const waiter of slot.waiters) {
      waiter.cleanup()
      waiter.resolve(retired)
    }
    slot.waiters.clear()
  }

  return {
    probe,
    retire,
    environmentIds: () => [...slots.keys()],
    closeForBot: (botId) => {
      for (const id of slots.keys()) {
        const key = teammateViewKeyOf(id)
        if (key && parsePersonWorkspaceKey(key)?.botId === botId) {
          deps.closeConnection(id)
        }
      }
    }
  }
}
