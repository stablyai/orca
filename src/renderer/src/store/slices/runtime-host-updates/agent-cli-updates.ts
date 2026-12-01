import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type {
  AgentCliUpdateAgent,
  AgentCliUpdateRunResult
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  AGENT_CLI_UPDATES_AT_ONCE,
  callAgentCliUpdateRun,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../../shared/app-lifecycle/identity/app-version'
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

import { createAgentCliUpdateChecks } from './agent-cli-update-checks'
import {
  agentCliUpdateHostKey,
  agentCliUpdateHostOnline,
  agentCliUpdateHostVerifies
} from './agent-cli-update-target'

export {
  agentCliUpdateHostCheckable,
  agentCliUpdateHostFlagsKey,
  parseAgentCliUpdateHostFlags,
  agentCliUpdateHostKey,
  agentCliUpdateHostOnline,
  agentCliUpdateHostTarget,
  agentCliUpdateCardHostEligible
} from './agent-cli-update-target'
export type { AgentCliUpdateHost, AgentCliUpdateRun }

const EMPTY_HOST: AgentCliUpdateHost = { updates: [], runs: {} }
export type AgentCliUpdatesSlice = {
  agentCliUpdates: ReadonlyMap<string, AgentCliUpdateHost>
  /** Asks the host which of the user's own CLIs are behind; the host caches its answer. */
  checkAgentCliUpdates: (target: RuntimeClientTarget) => Promise<void>
  /** Checks again now, after any answer already on its way, e.g. once an update finished on the host. */
  recheckAgentCliUpdates: (target: RuntimeClientTarget) => void
  /** Checks as `checkAgentCliUpdates` does, but past a much shorter interval, when the user opens the list. */
  checkAgentCliUpdatesOnOpen: (target: RuntimeClientTarget, explicit?: boolean) => Promise<void>
  /** Drops the answers of paired hosts that were removed or re-paired; a disconnected host keeps its own. */
  forgetAgentCliUpdateHosts: (environmentIds: readonly string[]) => void
  /** Clears cached CLI update state when background agent CLI update checks are turned off. */
  clearAgentCliUpdates: () => void
  /** Resolves true once the host reports the CLI current. */
  runAgentCliUpdate: (target: RuntimeClientTarget, agent: AgentCliUpdateAgent) => Promise<boolean>
}

export const createAgentCliUpdatesSlice: StateCreator<AppState, [], [], AgentCliUpdatesSlice> = (
  set,
  get,
  store
) => {
  const flights = new Map<string, Map<AgentCliUpdateAgent, Promise<boolean>>>()
  let attemptSequence = 0
  const writeHost = (key: string, write: (host: AgentCliUpdateHost) => AgentCliUpdateHost) =>
    set((state) => {
      // A run result from a removed host must not list it again.
      if (state.removedRuntimeEnvironmentIds.has(key)) {
        return state
      }
      const host = state.agentCliUpdates.get(key) ?? EMPTY_HOST
      const updated = write(host)
      if (updated === host) {
        return state
      }
      const next = new Map(state.agentCliUpdates)
      next.set(key, updated)
      return { agentCliUpdates: next }
    })
  const { forget, clear, ...checks } = createAgentCliUpdateChecks(get, store, writeHost)
  const updateSlotsByHost = new Map<string, PrioritySemaphore>()
  const updateSlots = (key: string): PrioritySemaphore => {
    let slots = updateSlotsByHost.get(key)
    if (!slots) {
      slots = new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE)
      updateSlotsByHost.set(key, slots)
    }
    return slots
  }
  const writeRun = (key: string, agent: AgentCliUpdateAgent, run: AgentCliUpdateRun) =>
    writeHost(key, (host) => ({ ...host, runs: { ...host.runs, [agent]: run } }))
  const settleRun = (
    key: string,
    agent: AgentCliUpdateAgent,
    attempt: number,
    targetVersion: string | undefined,
    result: AgentCliUpdateRunResult,
    answered: boolean,
    expectsVerification: boolean
  ): AgentCliUpdateRun => {
    // No target is an older offer's compatibility case; a malformed one proves nothing.
    const verified =
      result.ok &&
      result.verifiedVersion &&
      isValidAppVersion(result.verifiedVersion) &&
      (targetVersion === undefined ||
        (isValidAppVersion(targetVersion) &&
          compareAppVersions(result.verifiedVersion, targetVersion) >= 0))
    const run: AgentCliUpdateRun = verified
      ? { phase: 'verified', attempt, version: result.verifiedVersion }
      : result.ok && !expectsVerification && result.verifiedVersion === undefined
        ? { phase: 'legacy-complete', attempt }
        : {
            phase: 'failed',
            output: result.ok ? '' : result.output,
            finishedAt: Date.now(),
            attempt,
            ...(!answered || result.ok ? { unknown: true } : {}),
            ...(targetVersion ? { targetVersion } : {}),
            ...(!result.ok && result.blocked ? { blocked: true } : {}),
            ...(!result.ok && result.command ? { command: result.command } : {})
          }
    const completedVersion = run.phase === 'verified' ? run.version : targetVersion
    const completed = run.phase === 'verified' || run.phase === 'legacy-complete'
    writeHost(key, (host) => ({
      ...host,
      updates: completed
        ? host.updates.filter(
            (update) =>
              update.agent !== agent ||
              (completedVersion &&
                isValidAppVersion(completedVersion) &&
                compareAppVersions(update.latestVersion, completedVersion) > 0)
          )
        : host.updates,
      runs: { ...host.runs, [agent]: run },
      // This session's success, which the outdated agy notice reads; a later check that offers the agent again clears it.
      ...(completed ? { updated: { ...host.updated, [agent]: true } } : {})
    }))
    return run
  }
  return {
    agentCliUpdates: new Map(),

    ...checks,

    forgetAgentCliUpdateHosts: (environmentIds) => {
      environmentIds.forEach((id) => {
        forget(id)
        flights.delete(id)
        updateSlotsByHost.delete(id)
      })
      set((state) => {
        const next = new Map(state.agentCliUpdates)
        environmentIds.forEach((id) => next.delete(id))
        return next.size === state.agentCliUpdates.size ? state : { agentCliUpdates: next }
      })
    },

    // Drops offers and any check still out, but keeps every run: an update already started still
    // settles from its reply, and an unconfirmed one keeps its guard for when checks come back.
    clearAgentCliUpdates: () => {
      clear()
      set((state) => {
        let next: Map<string, AgentCliUpdateHost> | null = null
        for (const [key, host] of state.agentCliUpdates) {
          if (host.updates.length === 0) {
            continue
          }
          next ??= new Map(state.agentCliUpdates)
          if (Object.keys(host.runs).length === 0 && !host.updated) {
            next.delete(key)
          } else {
            next.set(key, { ...host, updates: [] })
          }
        }
        return next ? { agentCliUpdates: next } : state
      })
    },

    runAgentCliUpdate: (target, agent) => {
      const key = agentCliUpdateHostKey(target)
      const registration = key ? getRuntimeEnvironmentRegistration(key) : undefined
      if (!agentCliUpdateHostOnline(get(), key)) {
        return Promise.resolve(false)
      }
      let hostFlights = flights.get(key)
      if (!hostFlights) {
        hostFlights = new Map()
        flights.set(key, hostFlights)
      }
      const existing = hostFlights.get(agent)
      if (existing) {
        return existing
      }
      const targetVersion = get()
        .agentCliUpdates.get(key)
        ?.updates.find((update) => update.agent === agent)?.latestVersion
      const expectsVerification = agentCliUpdateHostVerifies(get(), key)
      const attempt = ++attemptSequence
      const signal = AbortSignal.timeout(AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
      const current = (): boolean =>
        (!key || getRuntimeEnvironmentRegistration(key) === registration) &&
        flights.get(key) === hostFlights &&
        get().agentCliUpdates.get(key)?.runs[agent]?.attempt === attempt
      const request = (async () => {
        let release: (() => void) | undefined
        let sent = false
        try {
          release = await updateSlots(key).acquire(0, signal)
          if (!current()) {
            return false
          }
          if (!agentCliUpdateHostOnline(get(), key)) {
            settleRun(
              key,
              agent,
              attempt,
              targetVersion,
              { ok: false, output: 'Host offline' },
              true,
              expectsVerification
            )
            return false
          }
          writeRun(key, agent, { phase: 'running', attempt })
          const { result, answered, late } = await callAgentCliUpdateRun(() =>
            callRuntimeRpc<AgentCliUpdateRunResult>(
              target,
              'agentCliUpdate.run',
              { agent },
              {
                timeoutMs: AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
                signal,
                expectedEnvironmentPairingRevision: registration?.revision,
                beforeSend: () => {
                  if (!current() || signal.aborted || !agentCliUpdateHostOnline(get(), key)) {
                    throw new Error(
                      'The update was not sent because its host changed or disconnected.'
                    )
                  }
                  if (get().settings?.checkAgentCliUpdates === false) {
                    throw new Error('The update was not sent because CLI update checks are off.')
                  }
                  const offer = get()
                    .agentCliUpdates.get(key)
                    ?.updates.find((update) => update.agent === agent)
                  if (offer?.runnable === false) {
                    throw new Error('This installation now requires a manual update.')
                  }
                  sent = true
                }
              }
            )
          )
          if (!current()) {
            return false
          }
          const settled = settleRun(
            key,
            agent,
            attempt,
            targetVersion,
            result,
            answered || !sent,
            expectsVerification
          )
          if (late) {
            void late.then(({ result: answer, answered: didAnswer }) => {
              if (
                didAnswer &&
                current() &&
                get().agentCliUpdates.get(key)?.runs[agent] === settled
              ) {
                settleRun(key, agent, attempt, targetVersion, answer, true, expectsVerification)
              }
            })
          }
          if (
            settled.phase === 'legacy-complete' ||
            (settled.phase === 'failed' && settled.unknown)
          ) {
            get().recheckAgentCliUpdates(target)
          }
          return settled.phase === 'verified'
        } catch (error) {
          if (current()) {
            settleRun(
              key,
              agent,
              attempt,
              targetVersion,
              { ok: false, output: String(error) },
              !sent,
              expectsVerification
            )
          }
          return false
        } finally {
          release?.()
        }
      })()
      hostFlights.set(agent, request)
      writeRun(key, agent, { phase: 'queued', attempt })
      void request.finally(() => {
        if (hostFlights.get(agent) === request) {
          hostFlights.delete(agent)
        }
      })
      return request
    }
  }
}
