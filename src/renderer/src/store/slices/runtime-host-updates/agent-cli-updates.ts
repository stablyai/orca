import { isProjectScopeRefusal } from '../../../runtime/rpc/calls/runtime-rpc-result'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  AGENT_CLI_UPDATES_AT_ONCE,
  agentCliUpdateRunAfter,
  agentCliUpdateRunsAfterCheck,
  callAgentCliUpdateRun,
  sameAgentCliUpdates,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'

// Chat starts come in bursts; one ask per host in this window is enough.
const CHECK_INTERVAL_MS = 10 * 60_000
// Opening the update list checks sooner; a CLI updated in a terminal sends no finish event.
const OPEN_CHECK_INTERVAL_MS = 10_000

export type { AgentCliUpdateHost, AgentCliUpdateRun }

/** '' is this computer; otherwise the paired server's environment id. */
export function agentCliUpdateHostKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? '' : target.environmentId
}

export function agentCliUpdateHostTarget(key: string): RuntimeClientTarget {
  return key === '' ? { kind: 'local' } : { kind: 'environment', environmentId: key }
}

const EMPTY_HOST: AgentCliUpdateHost = { updates: [], runs: {} }
const LOCAL_TARGET = { kind: 'local' } as const
const checks = new Map<string, Promise<void>>()
const checkedAt = new Map<string, number>()
// Whether this window follows this computer's finished updates; paired hosts announce them as client events.
let followsLocal = false
// Hosts with a re-check already waiting on an answer in flight; more finished updates join it.
const rechecking = new Set<string>()

export type AgentCliUpdatesSlice = {
  agentCliUpdates: ReadonlyMap<string, AgentCliUpdateHost>
  /** Asks the host which of the user's own CLIs are behind; the host caches its answer. */
  checkAgentCliUpdates: (target: RuntimeClientTarget) => Promise<void>
  /** Checks again now, after any answer already on its way, e.g. once an update finished on the host. */
  recheckAgentCliUpdates: (target: RuntimeClientTarget) => void
  /** Checks as `checkAgentCliUpdates` does, but past a much shorter interval, when the user opens the list. */
  checkAgentCliUpdatesOnOpen: (target: RuntimeClientTarget) => Promise<void>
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
  const writeHost = (key: string, write: (host: AgentCliUpdateHost) => AgentCliUpdateHost) =>
    set((state) => {
      // A run result from a removed host must not list it again.
      if (state.removedRuntimeEnvironmentIds.has(key)) {
        return state
      }
      const next = new Map(state.agentCliUpdates)
      next.set(key, write(state.agentCliUpdates.get(key) ?? EMPTY_HOST))
      return { agentCliUpdates: next }
    })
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
  /** Records a run's answer; returns the failed run it wrote, or null when the update landed. */
  const settleRun = (
    key: string,
    agent: AgentCliUpdateAgent,
    result: AgentCliUpdateRunResult
  ): AgentCliUpdateRun | null => {
    const failed = agentCliUpdateRunAfter(result, Date.now())
    if (failed) {
      writeRun(key, agent, failed)
      return failed
    }
    writeHost(key, (host) => {
      const runs = { ...host.runs }
      delete runs[agent]
      return {
        updates: host.updates.filter((update) => update.agent !== agent),
        runs,
        updated: { ...host.updated, [agent]: true }
      }
    })
    return null
  }
  const hostAnswers = (target: RuntimeClientTarget): boolean =>
    target.kind === 'local' ||
    lastVerifiedRuntimeStatus(
      runtimeStatusSubscriptionsFor(store).readStatuses().get(target.environmentId)
    )?.capabilities?.includes(AGENT_CLI_UPDATE_RUNTIME_CAPABILITY) === true
  // An update run from any window re-checks here at once, so this window drops its older answer.
  const followLocal = (): void => {
    if (followsLocal) {
      return
    }
    followsLocal = true
    let lost = false
    let unsubscribe: (() => void) | undefined
    // Why: an error frame leaves the stream's listener registered, and the next check subscribes again.
    const lose = (): void => {
      if (lost) {
        return
      }
      lost = true
      followsLocal = false
      unsubscribe?.()
    }
    subscribeRuntimeRpc(LOCAL_TARGET, 'agentCliUpdate.subscribe', null, {
      onEvent: (result) => {
        if (
          !lost &&
          typeof result === 'object' &&
          result !== null &&
          'agent' in result &&
          result.agent
        ) {
          get().recheckAgentCliUpdates(LOCAL_TARGET)
        }
      },
      onError: lose,
      onClose: lose
    })
      .then((subscription) => {
        if (lost) {
          subscription.unsubscribe()
        } else {
          unsubscribe = subscription.unsubscribe
        }
      })
      .catch(lose)
  }
  const checkPastInterval = (target: RuntimeClientTarget, interval: number): Promise<void> => {
    if (get().settings?.checkAgentCliUpdates === false) {
      return Promise.resolve()
    }
    const key = agentCliUpdateHostKey(target)
    const last = checkedAt.get(key)
    if (!hostAnswers(target)) {
      return checks.get(key) ?? Promise.resolve()
    }
    if (target.kind === 'local') {
      followLocal()
    }
    if (last !== undefined && Date.now() - last < interval) {
      return checks.get(key) ?? Promise.resolve()
    }
    let check = checks.get(key)
    if (!check) {
      const sentAt = Date.now()
      checkedAt.set(key, sentAt)
      // A host forgotten meanwhile (removed or re-paired) must not get this answer or its failure.
      const current = (): boolean => checks.get(key) === check
      check = callRuntimeRpc<AgentCliUpdateCheckResult>(
        target,
        'agentCliUpdate.check',
        { agents: AGENT_CLI_UPDATE_AGENTS },
        { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
      )
        .then(({ updates, current: atLatest }) => {
          const host = get().agentCliUpdates.get(key) ?? EMPTY_HOST
          const runs = agentCliUpdateRunsAfterCheck(host.runs, atLatest, sentAt)
          const staleUpdated =
            host.updated !== undefined && updates.some((u) => host.updated?.[u.agent])
          // An unchanged answer leaves the store alone, so the status bar doesn't re-render.
          if (
            current() &&
            (runs !== host.runs || staleUpdated || !sameAgentCliUpdates(host.updates, updates))
          ) {
            writeHost(key, (fresh) => {
              const nextUpdated = fresh.updated ? { ...fresh.updated } : undefined
              if (nextUpdated) {
                for (const update of updates) {
                  delete nextUpdated[update.agent]
                }
              }
              return {
                updates,
                runs,
                ...(nextUpdated && Object.keys(nextUpdated).length > 0
                  ? { updated: nextUpdated }
                  : {})
              }
            })
          }
        })
        .catch((error: unknown) => {
          // Still asked (so rechecks apply), but a failure must not hold off the next ask for the interval.
          if (current()) {
            checkedAt.set(key, 0)
          }
          if (!isProjectScopeRefusal(error)) {
            console.warn('[agent-cli-update] check failed:', error)
          }
        })
        .finally(() => {
          if (current()) {
            checks.delete(key)
          }
        })
      checks.set(key, check)
    }
    return check
  }

  return {
    agentCliUpdates: new Map(),

    checkAgentCliUpdates: (target) => checkPastInterval(target, CHECK_INTERVAL_MS),

    checkAgentCliUpdatesOnOpen: (target) => checkPastInterval(target, OPEN_CHECK_INTERVAL_MS),

    forgetAgentCliUpdateHosts: (environmentIds) => {
      environmentIds.forEach((id) => {
        checkedAt.delete(id)
        checks.delete(id)
      })
      set((state) => {
        const next = new Map(state.agentCliUpdates)
        environmentIds.forEach((id) => next.delete(id))
        return next.size === state.agentCliUpdates.size ? state : { agentCliUpdates: next }
      })
    },

    clearAgentCliUpdates: () => {
      checkedAt.clear()
      checks.clear()
      rechecking.clear()
      set((state) => (state.agentCliUpdates.size === 0 ? state : { agentCliUpdates: new Map() }))
    },

    recheckAgentCliUpdates: (target) => {
      const key = agentCliUpdateHostKey(target)
      // Only a host this window has asked before; an answer still on its way may predate the update.
      if (!checkedAt.has(key) || rechecking.has(key)) {
        return
      }
      rechecking.add(key)
      void (checks.get(key) ?? Promise.resolve()).then(() => {
        rechecking.delete(key)
        // Past the interval, so this checks now, while the host stays one this window asked.
        checkedAt.set(key, 0)
        return get().checkAgentCliUpdates(target)
      })
    },

    runAgentCliUpdate: async (target, agent) => {
      const key = agentCliUpdateHostKey(target)
      const phase = get().agentCliUpdates.get(key)?.runs[agent]?.phase
      if (phase === 'running' || phase === 'queued') {
        return false
      }
      writeRun(key, agent, { phase: 'queued' })
      const release = await updateSlots(key).acquire(0)
      writeRun(key, agent, { phase: 'running' })
      const { result, late } = await callAgentCliUpdateRun(() =>
        callRuntimeRpc<AgentCliUpdateRunResult>(
          target,
          'agentCliUpdate.run',
          { agent },
          { timeoutMs: AGENT_CLI_UPDATE_RUN_TIMEOUT_MS }
        )
      ).finally(release)
      const settled = settleRun(key, agent, result)
      if (late && settled) {
        // A late answer from the host still decides the row, unless a newer run has replaced it; a
        // drop after the ceiling says nothing new, and the host's finish event re-checks the CLI.
        void late.then(({ result: answer, answered }) => {
          if (answered && get().agentCliUpdates.get(key)?.runs[agent] === settled) {
            settleRun(key, agent, answer)
          }
        })
      }
      return result.ok
    }
  }
}
