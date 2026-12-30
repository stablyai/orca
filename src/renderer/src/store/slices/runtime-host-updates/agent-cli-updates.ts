import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { StateCreator } from 'zustand'
import { selectAgentCliMode } from './select-agent-cli-mode'
import { createAgentCliAutoUpdateFollower } from './follow-agent-cli-auto-update'
import type { AppState } from '../../types'
import { runtimeStatusSubscriptionsFor } from '../runtime-status/views/runtime-status-subscriptions'
import {
  AGENT_CLI_UPDATE_AGENTS,
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdateAgent,
  type AgentCliUpdateRunResult
} from '#shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  AGENT_CLI_UPDATES_AT_ONCE,
  agentCliUpdateRunAfter,
  callAgentCliUpdateRun,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '#shared/agent-launch/installation/agent-cli-update-runs'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { subscribeRuntimeRpc } from '@/runtime/rpc/subscriptions/runtime-rpc-subscribe'
import {
  agentCliUpdateHostKey,
  agentCliUpdateHostTarget,
  agentCliCheckScopeKey,
  agentCliCheckScopeAskedWithin,
  applyAgentCliCheckAnswer,
  applyAgentCliRunAnswer,
  FULL_CHECK_SCOPE,
  setScopedEntry
} from './agent-cli-update-check-scope'
import { isRemovedRuntimeEnvironmentId } from '../../host-catalog/removed-runtime-host-rows'

// Chat starts come in bursts; one ask per host in this window is enough.
const CHECK_INTERVAL_MS = 10 * 60_000
// Opening the update list checks sooner; a CLI updated in a terminal sends no finish event.
const OPEN_CHECK_INTERVAL_MS = 10_000

export type { AgentCliUpdateHost, AgentCliUpdateRun }

type CheckAgentCliUpdatesOnOpenOptions = {
  agents?: readonly AgentCliUpdateAgent[]
  refreshModelList?: boolean
}

export { agentCliUpdateHostKey, agentCliUpdateHostTarget } from './agent-cli-update-check-scope'

const EMPTY_HOST: AgentCliUpdateHost = { updates: [], runs: {} }
const LOCAL_TARGET = { kind: 'local' } as const
const checks = new Map<string, Map<string, Promise<void>>>()
const checkedAt = new Map<string, Map<string, number>>()
const appliedSeq = new Map<string, Map<AgentCliUpdateAgent, number>>()
let checkSeq = 0
// Whether this window follows this computer's finished updates; paired hosts announce them as client events.
let followsLocal = false
// Hosts with a re-check already waiting on an answer in flight; more finished updates join it.
const rechecking = new Set<string>()

export type AgentCliUpdatesSlice = {
  agentCliUpdates: ReadonlyMap<string, AgentCliUpdateHost>
  /** Asks the host which of the user's own CLIs are behind; the host caches its answer. */
  checkAgentCliUpdates: (target: RuntimeClientTarget, onFresh?: () => void) => Promise<void>
  followAgentCliAutoUpdate: () => () => void
  /** Checks again now, after any answer already on its way, e.g. once an update finished on the host. */
  recheckAgentCliUpdates: (target: RuntimeClientTarget) => void
  /** Checks as `checkAgentCliUpdates` does, but past a much shorter interval, when the user opens the list. */
  checkAgentCliUpdatesOnOpen: (
    target: RuntimeClientTarget,
    options?: CheckAgentCliUpdatesOnOpenOptions
  ) => Promise<void>
  /** Drops the answers of paired hosts that were removed or re-paired; a disconnected host keeps its own. */
  forgetAgentCliUpdateHosts: (environmentIds: readonly string[]) => void
  /** Clears cached CLI update state when background agent CLI update checks are turned off. */
  clearAgentCliUpdates: () => void
  /** Resolves true once the host reports the CLI current. */
  runAgentCliUpdate: (
    target: RuntimeClientTarget,
    agent: AgentCliUpdateAgent,
    /** The chat whose refused request the host carries on once the update lands. */
    sessionId?: string
  ) => Promise<boolean>
}

export const createAgentCliUpdatesSlice: StateCreator<AppState, [], [], AgentCliUpdatesSlice> = (
  set,
  get,
  store
) => {
  const disabled = (key: string) => !key && selectAgentCliMode(get()) === 'off'
  const writeHost = (
    key: string,
    write: (host: AgentCliUpdateHost) => AgentCliUpdateHost,
    settling?: AgentCliUpdateAgent
  ) =>
    set((state) => {
      // A run result from a removed host must not list it again.
      if (
        isRemovedRuntimeEnvironmentId(key, state.removedRuntimeEnvironmentIds) ||
        (disabled(key) && !(settling && state.agentCliUpdates.get(key)?.runs[settling]))
      ) {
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
    result: AgentCliUpdateRunResult | null,
    offered?: string
  ): AgentCliUpdateRun | null => {
    const failed = result && agentCliUpdateRunAfter(result, Date.now(), offered)
    if (result?.ok) {
      // A check sent before this may have read the version it replaced.
      setScopedEntry(appliedSeq, key, agent, ++checkSeq)
    }
    writeHost(
      key,
      (host) =>
        applyAgentCliRunAnswer(
          host,
          agent,
          failed,
          result?.ok === true,
          result?.ok ? result.version : undefined
        ),
      agent
    )
    return failed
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
  const checkPastInterval = (
    target: RuntimeClientTarget,
    interval: number,
    options?: CheckAgentCliUpdatesOnOpenOptions,
    onFresh?: () => void
  ): Promise<void> => {
    const key = agentCliUpdateHostKey(target)
    if (disabled(key)) {
      return Promise.resolve()
    }
    const scopedAgents = options?.agents?.length ? [...new Set(options.agents)] : undefined
    const refreshModelList = options?.refreshModelList === true
    const scope = agentCliCheckScopeKey(scopedAgents, refreshModelList)
    if (!hostAnswers(target)) {
      return checks.get(key)?.get(scope) ?? Promise.resolve()
    }
    if (target.kind === 'local') {
      followLocal()
    }
    const answeredBy = agentCliCheckScopeAskedWithin(checkedAt.get(key), scope, interval)
    if (answeredBy !== null) {
      return checks.get(key)?.get(answeredBy) ?? Promise.resolve()
    }
    let check = checks.get(key)?.get(scope)
    if (!check) {
      const sentAt = Date.now()
      const seq = ++checkSeq
      setScopedEntry(checkedAt, key, scope, sentAt)
      const requestedAgents = scopedAgents ?? AGENT_CLI_UPDATE_AGENTS
      // A host forgotten meanwhile (removed or re-paired) must not get this answer or its failure.
      const current = (): boolean => checks.get(key)?.get(scope) === check
      check = callRuntimeRpc<RpcResultByMethod['agentCliUpdate.check']>(
        target,
        'agentCliUpdate.check',
        {
          agents: requestedAgents,
          ...(refreshModelList ? { refreshModelList: true } : {})
        } satisfies RpcSendParamsExcept<'agentCliUpdate.check', 'agents'>,
        { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
      )
        .then((answer) => {
          const { updates, channelLags } = answer
          if (!current()) {
            return
          }
          if (!scopedAgents && refreshModelList) {
            setScopedEntry(checkedAt, key, FULL_CHECK_SCOPE, sentAt)
          }
          const hostApplied = appliedSeq.get(key)
          const eligible = new Set(
            requestedAgents.filter((agent) => seq > (hostApplied?.get(agent) ?? 0))
          )
          if (eligible.size === 0) {
            return
          }
          eligible.forEach((agent) => setScopedEntry(appliedSeq, key, agent, seq))
          const lags = channelLags ?? []
          const host = get().agentCliUpdates.get(key) ?? EMPTY_HOST
          if (applyAgentCliCheckAnswer(host, updates, lags, answer, eligible, sentAt) !== host) {
            writeHost(key, (fresh) =>
              applyAgentCliCheckAnswer(fresh, updates, lags, answer, eligible, sentAt)
            )
          }
          onFresh?.()
        })
        .catch((error: unknown) => {
          // Still asked (so rechecks apply), but a failure must not hold off the next ask for the interval.
          if (current()) {
            checkedAt.get(key)?.set(scope, 0)
          }
          console.warn('[agent-cli-update] check failed:', error)
        })
        .finally(() => {
          if (current()) {
            checks.get(key)?.delete(scope)
          }
        })
      setScopedEntry(checks, key, scope, check)
    }
    return check
  }

  return {
    agentCliUpdates: new Map(),

    checkAgentCliUpdates: (target, onFresh) =>
      checkPastInterval(target, CHECK_INTERVAL_MS, undefined, onFresh),

    followAgentCliAutoUpdate: createAgentCliAutoUpdateFollower(writeRun, settleRun),

    checkAgentCliUpdatesOnOpen: (target, options) =>
      checkPastInterval(target, OPEN_CHECK_INTERVAL_MS, options),

    forgetAgentCliUpdateHosts: (environmentIds) => {
      const keys = environmentIds.map((id) => agentCliUpdateHostKey(agentCliUpdateHostTarget(id)))
      keys.forEach((key) => {
        checkedAt.delete(key)
        checks.delete(key)
        appliedSeq.delete(key)
        rechecking.delete(key)
      })
      set((state) => {
        const next = new Map(state.agentCliUpdates)
        keys.forEach((key) => next.delete(key))
        return next.size === state.agentCliUpdates.size ? state : { agentCliUpdates: next }
      })
    },

    clearAgentCliUpdates: () => get().forgetAgentCliUpdateHosts(['']),

    recheckAgentCliUpdates: (target) => {
      const key = agentCliUpdateHostKey(target)
      // Only a host this window has asked before; an answer still on its way may predate the update.
      if (!checkedAt.has(key) || rechecking.has(key)) {
        return
      }
      rechecking.add(key)
      void (checks.get(key)?.get(FULL_CHECK_SCOPE) ?? Promise.resolve()).then(() => {
        rechecking.delete(key)
        // Past the interval, so this checks now, while the host stays one this window asked.
        const times = checkedAt.get(key)
        if (times) {
          times.clear()
          times.set(FULL_CHECK_SCOPE, 0)
        }
        return get().checkAgentCliUpdates(target)
      })
    },

    runAgentCliUpdate: async (target, agent, sessionId) => {
      const key = agentCliUpdateHostKey(target)
      const host = get().agentCliUpdates.get(key)
      const phase = host?.runs[agent]?.phase
      if (phase === 'running' || phase === 'queued') {
        return false
      }
      // A check can change the offer while this runs.
      const offered = host?.updates.find((entry) => entry.agent === agent)?.latestVersion
      writeRun(key, agent, { phase: 'queued' })
      const release = await updateSlots(key).acquire(0)
      writeRun(key, agent, { phase: 'running' })
      // A browser's local call gives up after 30 seconds; a call to its server waits for the update.
      const environmentId = getPairedWebClientEnvironmentId(get())
      const { result, late } = await callAgentCliUpdateRun(() =>
        callRuntimeRpc(
          environmentId ? { kind: 'environment', environmentId } : target,
          'agentCliUpdate.run',
          { agent, ...(sessionId ? { sessionId } : {}) },
          { timeoutMs: 30_000, responseTimeoutMs: AGENT_CLI_UPDATE_RUN_TIMEOUT_MS }
        )
      ).finally(release)
      const settled = settleRun(key, agent, result, offered)
      if (late && settled) {
        // A late answer from the host still decides the row, unless a newer run has replaced it; a
        // drop after the ceiling says nothing new, and the host's finish event re-checks the CLI.
        void late.then(({ result: answer, answered }) => {
          if (answered && get().agentCliUpdates.get(key)?.runs[agent] === settled) {
            settleRun(key, agent, answer, offered)
          }
        })
      }
      return result.ok
    }
  }
}
