import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../../src/shared/app-lifecycle/identity/app-version'
import type {
  AgentCliChannelLag,
  AgentCliUpdate,
  AgentCliUpdateAgent,
  AgentCliUpdateCheckResult
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATES_AT_ONCE,
  agentCliUpdateRunsAfterCheck,
  sameAgentCliUpdates,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { PrioritySemaphore } from '../../../../../src/shared/concurrency/priority-semaphore'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  createHostUpdateEventState,
  forgetUnansweredRun,
  type CheckAttempt,
  type HostUpdateEventState
} from './host-agent-cli-lost-runs'

/** A computer's CLIs as Edit computer shows them; `done` keeps "Updated to" rows until the screen opens again. */
export type HostAgentCliUpdates = AgentCliUpdateHost & {
  /** The original row identifies the only late reply that can resolve this notice. */
  unknown: AgentCliUpdateHost['runs']
  current?: readonly AgentCliUpdateAgent[]
  checkFailed?: boolean
  done: Partial<Record<AgentCliUpdateAgent, string>>
  /** Agents updated during this app session; persists across Edit computer visits until a check sees them behind again. */
  updated?: Partial<Record<AgentCliUpdateAgent, true>>
}

export const EMPTY_HOST_AGENT_CLI_UPDATES: HostAgentCliUpdates = {
  updates: [],
  runs: {},
  done: {},
  unknown: {}
}

export function clearDoneUpdates(host: HostAgentCliUpdates): HostAgentCliUpdates {
  return Object.keys(host.done).length === 0 ? host : { ...host, done: {} }
}

export function withRunState(
  host: HostAgentCliUpdates,
  agent: AgentCliUpdateAgent,
  run: AgentCliUpdateRun
): HostAgentCliUpdates {
  const next = clearUnknownOutcome(host, agent)
  const runs = { ...host.runs, [agent]: run }
  if (run.phase !== 'queued' || (host.done[agent] === undefined && !host.updated?.[agent])) {
    return { ...next, runs }
  }
  const done = { ...host.done }
  const updated = { ...host.updated }
  delete done[agent]
  delete updated[agent]
  return { ...next, runs, done, updated }
}

export function clearUnknownOutcome(
  host: HostAgentCliUpdates,
  agent: AgentCliUpdateAgent
): HostAgentCliUpdates {
  if (!host.unknown[agent]) {
    return host
  }
  const unknown = { ...host.unknown }
  delete unknown[agent]
  return { ...host, unknown }
}

export function markOutcomeUnknown(
  host: HostAgentCliUpdates,
  agent: AgentCliUpdateAgent,
  row: AgentCliUpdateRun
): HostAgentCliUpdates {
  const runs = { ...host.runs }
  delete runs[agent]
  return { ...host, runs, unknown: { ...host.unknown, [agent]: row } }
}

export function isBusyRun(run: AgentCliUpdateRun | undefined): boolean {
  return run?.phase === 'queued' || run?.phase === 'running'
}

export type InFlightCheck = {
  promise: Promise<void>
  attempt: CheckAttempt
}

type LandedUpdate = { revision: number; finishTarget?: string }

export type HostEntry = {
  state: HostAgentCliUpdates
  check: InFlightCheck | null
  forced: InFlightCheck | null
  checkedAt: number
  slots: PrioritySemaphore
  events: HostUpdateEventState
  revision: number
  updatedAt: Map<AgentCliUpdateAgent, LandedUpdate>
  client: RpcClient | null
}

export function createHostEntry(): HostEntry {
  return {
    state: EMPTY_HOST_AGENT_CLI_UPDATES,
    check: null,
    forced: null,
    checkedAt: 0,
    slots: new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE),
    events: createHostUpdateEventState(),
    revision: 0,
    updatedAt: new Map(),
    client: null
  }
}

export function snapshotCliRuns({ state, events }: HostEntry) {
  const lost = [...events.unanswered].map(([agent, { row, finished }]) => ({
    agent,
    row,
    finished
  }))
  return { lost, runs: state.runs }
}

export function applyHostCliCheckAnswer(
  host: HostAgentCliUpdates,
  events: HostUpdateEventState,
  current: readonly AgentCliUpdateAgent[] | undefined,
  updates: readonly AgentCliUpdate[],
  channelLags: readonly AgentCliChannelLag[],
  sent: ReturnType<typeof snapshotCliRuns>,
  sentClock: number
): HostAgentCliUpdates {
  for (const { agent, row, finished } of sent.lost) {
    if (
      events.unanswered.get(agent)?.row === row &&
      (finished || !current || current.includes(agent))
    ) {
      forgetUnansweredRun(events, agent)
      host = markOutcomeUnknown(host, agent, row)
    }
  }
  // A version read started before a late failure must not clear that failure, even in the same tick.
  const checked = current?.filter((agent) => sent.runs[agent] === host.runs[agent])
  const runs = agentCliUpdateRunsAfterCheck(host.runs, checked, sentClock)
  const staleUpdated = host.updated !== undefined && updates.some((u) => host.updated?.[u.agent])
  if (
    runs === host.runs &&
    !staleUpdated &&
    !host.checkFailed &&
    host.current?.length === current?.length &&
    !current?.some((agent, index) => host.current?.[index] !== agent) &&
    sameAgentCliUpdates(host.updates, updates, host.channelLags, channelLags)
  ) {
    return host
  }
  const nextUpdated = host.updated ? { ...host.updated } : undefined
  if (nextUpdated) {
    for (const update of updates) {
      delete nextUpdated[update.agent]
    }
  }
  return {
    current,
    updates,
    ...(channelLags.length > 0 ? { channelLags } : {}),
    runs,
    done: host.done,
    unknown: host.unknown,
    ...(nextUpdated && Object.keys(nextUpdated).length > 0 ? { updated: nextUpdated } : {})
  }
}

// A delayed finish from another run can still report the old installation.
function observedInstall(offer: AgentCliUpdate | AgentCliChannelLag, target?: string): boolean {
  return (
    !!target &&
    isValidAppVersion(target) &&
    isValidAppVersion(offer.installedVersion) &&
    compareAppVersions(offer.installedVersion, target) >= 0
  )
}

export function filterStaleCheckAnswer(
  answer: AgentCliUpdateCheckResult,
  updatedAt: ReadonlyMap<AgentCliUpdateAgent, LandedUpdate>,
  sentAt: number
): { updates: AgentCliUpdate[]; channelLags: AgentCliChannelLag[] } {
  const current = (offer: AgentCliUpdate | AgentCliChannelLag) => {
    const landed = updatedAt.get(offer.agent)
    return !landed || landed.revision <= sentAt || observedInstall(offer, landed.finishTarget)
  }
  return {
    updates: answer.updates.filter(current),
    channelLags: (answer.channelLags ?? []).filter(current)
  }
}

export function applyHostCliRunSuccess(
  host: HostAgentCliUpdates,
  agent: AgentCliUpdateAgent,
  target: string,
  refreshed: boolean
): HostAgentCliUpdates {
  const runs = { ...host.runs }
  delete runs[agent]
  host = clearUnknownOutcome(host, agent)
  const done = { ...host.done, [agent]: target }
  if (
    refreshed &&
    host.updates.some((update) => update.agent === agent && observedInstall(update, target))
  ) {
    return { ...host, runs, done }
  }
  return {
    current: host.current,
    checkFailed: host.checkFailed,
    updates: host.updates.filter((u) => u.agent !== agent),
    ...(host.channelLags?.length ? { channelLags: host.channelLags } : {}),
    runs,
    done,
    unknown: host.unknown,
    updated: { ...host.updated, [agent]: true }
  }
}
