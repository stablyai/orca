import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import { readThisComputerDetectedAgents } from './agent-hook-consent-inventory'
import type { AppState } from '@/store/types'
import { resolveWorktreeResourceTarget } from '@/runtime/hosts/platform/execution-host-facts'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { AgentHookTarget } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabled } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  isAgentHookTarget,
  readAgentHookConsent
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { watchAgentTerminalArrivals } from '../terminal-pane/provider-notices/agent-presence/agent-terminal-arrivals'

export type AgentHookConsentCardOffer = {
  agent: AgentHookTarget
  /** Starts with `agent`; the rest are other detected, undecided agents one Install can cover. */
  agents: AgentHookTarget[]
  configPath: string
}

let current: AgentHookConsentCardOffer | null = null
let resolving = false
// The card's own answer is in flight; its result view owns closing.
let answeringOnCard = false
const waiting: AgentHookTarget[] = []
// Later lasts until Orca restarts, so the agent's next start after that asks again.
const laterThisRun = new Set<AgentHookTarget>()
// Agents the arrival watch already reported this run; it stops watching once all are (bounded by agents).
const reportedThisRun = new Set<string>()
const listeners = new Set<() => void>()

function publish(next: AgentHookConsentCardOffer | null): void {
  current = next
  for (const listener of listeners) {
    listener()
  }
}

function isUndecided(agent: AgentHookTarget): boolean {
  return readAgentHookConsent(useAppStore.getState().settings, agent) === null
}

async function showNext(): Promise<void> {
  if (current || resolving) {
    return
  }
  const agent = waiting.shift()
  if (!agent) {
    return
  }
  resolving = true
  try {
    // Main adopts hooks already on disk and finds the other agents one Install can cover.
    const offer = await window.api.agentHookConsent.offer(agent)
    if (offer.ask && isUndecided(agent) && !laterThisRun.has(agent)) {
      // One Install covers only CLIs this computer actually has.
      const detected = new Set<string>(await useAppStore.getState().ensureNativeDetectedAgents())
      // Settings may have answered while detection ran.
      if (isUndecided(agent) && !laterThisRun.has(agent)) {
        publish({
          agent,
          agents: offer.agents.filter(
            (other) =>
              other === agent ||
              (detected.has(other) && !laterThisRun.has(other) && isUndecided(other))
          ),
          // That path is this computer's file; an agent only inside WSL keeps its hooks elsewhere.
          configPath: detected.has(agent) ? offer.configPath : ''
        })
      }
    }
  } catch (error) {
    console.warn('[agent-hook-consent] could not check hooks for', agent, error)
    retryLater(agent)
  } finally {
    resolving = false
  }
  void showNext()
}

const failedChecks = new Map<AgentHookTarget, number>()
const MAX_CHECK_ATTEMPTS = 3

// The arrival watcher reports each agent once, so a failed check retries here with backoff.
function retryLater(agent: AgentHookTarget): void {
  const attempts = (failedChecks.get(agent) ?? 0) + 1
  failedChecks.set(agent, attempts)
  if (attempts < MAX_CHECK_ATTEMPTS) {
    setTimeout(() => enqueue(agent), 5000 * attempts)
  }
}

function enqueue(agent: string): void {
  if (!isAgentHookTarget(agent) || laterThisRun.has(agent) || !isUndecided(agent)) {
    return
  }
  if (current?.agent === agent || waiting.includes(agent)) {
    return
  }
  waiting.push(agent)
  void showNext()
}

// Consent covers this computer, WSL hosts included: the desktop's WSL relay installs their hooks.
// An SSH or remote host keeps installing hooks itself.
function isLocalWorktree(state: AppState, worktreeId: string): boolean {
  const host = resolveWorktreeResourceTarget(state, worktreeId).host
  if (host === null || host.kind === 'local') {
    return true
  }
  return (
    host.kind === 'runtime' &&
    (state.runtimeEnvironments ?? []).some(
      (environment) =>
        environment.id === host.environmentId && isWslHostRuntimeEnvironment(environment)
    )
  )
}

/**
 * Agents a card could still ask about this run: unanswered CLIs found on this computer. Empty once
 * those are answered or hooks are off, so the arrival watch stops scanning (a CLI that isn't here can't arrive).
 */
function wantedAgents(): ReadonlySet<string> {
  const state = useAppStore.getState()
  if (!isAgentStatusHooksEnabled(state.settings)) {
    return new Set()
  }
  // This computer's CLIs (WSL distros included), never a remote host's.
  const detectedAgentIds = readThisComputerDetectedAgents(state)
  if (!detectedAgentIds) {
    return new Set()
  }
  return new Set(
    detectedAgentIds.filter(
      (agent) =>
        isAgentHookTarget(agent) &&
        isUndecided(agent) &&
        !laterThisRun.has(agent) &&
        !reportedThisRun.has(agent)
    )
  )
}

// An answer from Settings (or another window) closes a card about it and drops it from the list.
function followSettingsAnswers(): () => void {
  return useAppStore.subscribe((state, previous) => {
    if (
      !current ||
      answeringOnCard ||
      state.settings?.agentHookConsent === previous.settings?.agentHookConsent
    ) {
      return
    }
    // Only a new answer counts: a settings refresh (or the card's own earlier Install) must not close it.
    const answeredNow = (agent: AgentHookTarget): boolean => {
      const next = readAgentHookConsent(state.settings, agent)
      return next !== null && next !== readAgentHookConsent(previous.settings, agent)
    }
    if (answeredNow(current.agent)) {
      publish(null)
      void showNext()
      return
    }
    const agents = current.agents.filter((agent) => agent === current?.agent || !answeredNow(agent))
    if (agents.length !== current.agents.length) {
      publish({ ...current, agents })
    }
  })
}

let stopArrivals: (() => void) | null = null

function reportArrival(agent: string): void {
  reportedThisRun.add(agent)
  enqueue(agent)
}

// The arrival watch runs only while some detected agent is unanswered; it stops itself after.
function syncArrivalWatch(): void {
  const nothingWanted = wantedAgents().size === 0
  // Stop at once when interest ends, even while hidden (the watcher only notices on a visible read).
  if (stopArrivals && nothingWanted) {
    stopArrivals()
    stopArrivals = null
  }
  if (stopArrivals || nothingWanted) {
    return
  }
  // Its first read can already find every agent and go idle before this assignment.
  let idle = false
  const stop = watchAgentTerminalArrivals(reportArrival, wantedAgents, isLocalWorktree, () => {
    idle = true
    stopArrivals = null
  })
  stopArrivals = idle ? null : stop
}

/** Watches terminals for each agent's first appearance this run; returns the unsubscribe. */
export function startAgentHookConsentWatch(): () => void {
  void useAppStore.getState().ensureNativeDetectedAgents()
  syncArrivalWatch()
  const stopFollow = followSettingsAnswers()
  // Two reference checks per write: a new detection or settings change may make an agent wanted.
  const stopWake = useAppStore.subscribe((state, previous) => {
    if (
      state.localDetectedAgentIdsByContext !== previous.localDetectedAgentIdsByContext ||
      state.settings !== previous.settings
    ) {
      syncArrivalWatch()
    }
  })
  return () => {
    stopArrivals?.()
    stopArrivals = null
    stopFollow()
    stopWake()
  }
}

/** `later` keeps this agent quiet until Orca restarts; otherwise it was decided. */
/** Marks the card's own Install or decline as in flight, so Settings-answer handling leaves it open. */
export function setAnsweringOnCard(active: boolean): void {
  answeringOnCard = active
}

export function closeAgentHookConsentOffer(options: { later: boolean }): void {
  answeringOnCard = false
  if (current && options.later) {
    laterThisRun.add(current.agent)
    syncArrivalWatch()
  }
  publish(null)
  void showNext()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAgentHookConsentOffer(): AgentHookConsentCardOffer | null {
  return useSyncExternalStore(subscribe, () => current)
}
