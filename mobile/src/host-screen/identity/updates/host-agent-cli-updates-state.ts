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
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  agentCliUpdateRunsAfterCheck,
  sameAgentCliUpdates,
  type AgentCliUpdateHost,
  type AgentCliUpdateRun
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { PrioritySemaphore } from '../../../../../src/shared/concurrency/priority-semaphore'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  createHostUpdateEventState,
  type CheckAttempt,
  type HostUpdateEventState,
  type UnansweredRun
} from './host-agent-cli-lost-runs'

/** A computer's CLIs as Edit computer shows them; `done` keeps "Updated to" rows until the screen opens again. */
export type HostAgentCliUpdates = AgentCliUpdateHost & {
  done: Partial<Record<AgentCliUpdateAgent, string>>
  /** Agents updated during this app session; persists across Edit computer visits until a check sees them behind again. */
  updated?: Partial<Record<AgentCliUpdateAgent, true>>
}

export const EMPTY_HOST_AGENT_CLI_UPDATES: HostAgentCliUpdates = { updates: [], runs: {}, done: {} }

export function clearDoneUpdates(host: HostAgentCliUpdates): HostAgentCliUpdates {
  return Object.keys(host.done).length === 0 ? host : { ...host, done: {} }
}

export function withRunState(
  host: HostAgentCliUpdates,
  agent: AgentCliUpdateAgent,
  run: AgentCliUpdateRun
): HostAgentCliUpdates {
  return { ...host, runs: { ...host.runs, [agent]: run } }
}

export function isBusyRun(run: AgentCliUpdateRun | undefined): boolean {
  return run?.phase === 'queued' || run?.phase === 'running'
}

export type InFlightCheck = { promise: Promise<void>; attempt: CheckAttempt }

type LandedUpdate = { revision: number; finishTarget?: string }

export type HostEntry = {
  state: HostAgentCliUpdates
  check: InFlightCheck | null
  forced: InFlightCheck | null
  checkedAt: number
  /** When each agent was last asked about on its own; Infinity while that answer is on its way. */
  agentCheckedAt: Map<AgentCliUpdateAgent, number>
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
    agentCheckedAt: new Map(),
    slots: new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE),
    events: createHostUpdateEventState(),
    revision: 0,
    updatedAt: new Map(),
    client: null
  }
}

export type LostRunSnapshot = {
  agent: AgentCliUpdateAgent
  row: AgentCliUpdateRun
  markedAt: number
  finishedBeforeSend: boolean
}

export function snapshotLostRuns(
  unanswered: ReadonlyMap<AgentCliUpdateAgent, UnansweredRun>
): LostRunSnapshot[] {
  return [...unanswered].map(([agent, run]) => ({
    agent,
    row: run.row,
    markedAt: run.markedAt,
    finishedBeforeSend: run.finished
  }))
}

export function settleLostRunsAfterCheck(
  unanswered: Map<AgentCliUpdateAgent, UnansweredRun>,
  lost: readonly LostRunSnapshot[],
  current: readonly AgentCliUpdateAgent[] | undefined,
  sentClock: number
): boolean {
  const hasCurrent = current !== undefined
  let changed = false
  for (const { agent, row, markedAt, finishedBeforeSend } of lost) {
    if (unanswered.get(agent)?.row !== row) {
      continue
    }
    const inCurrent = current?.includes(agent) === true
    const finished = finishedBeforeSend || sentClock - markedAt >= AGENT_CLI_UPDATE_RUN_TIMEOUT_MS
    // Stop following once confirmed current, once the host's finish event was read, on legacy
    // hosts without `current`, or once the host's max updater ceiling has elapsed.
    if (inCurrent || finished || !hasCurrent) {
      unanswered.delete(agent)
      changed = true
    }
  }
  return changed && unanswered.size === 0
}

/** Merges a check reply into host state, settling lost runs only once confirmed current or finished. */
export function applyHostCliCheckAnswer(
  host: HostAgentCliUpdates,
  current: readonly AgentCliUpdateAgent[] | undefined,
  updates: readonly AgentCliUpdate[],
  channelLags: readonly AgentCliChannelLag[],
  lost: readonly LostRunSnapshot[],
  sentClock: number
): HostAgentCliUpdates {
  const runs = { ...agentCliUpdateRunsAfterCheck(host.runs, current, sentClock) }
  const hasCurrent = current !== undefined
  for (const { agent, row, markedAt, finishedBeforeSend } of lost) {
    if (runs[agent] !== row) {
      continue
    }
    const inCurrent = current?.includes(agent) === true
    const inUpdates = updates.some((u) => u.agent === agent)
    const finished = finishedBeforeSend || sentClock - markedAt >= AGENT_CLI_UPDATE_RUN_TIMEOUT_MS
    // Keep the row while a mid-run check has no prior read on the host; clear it once confirmed
    // current, or once no longer offered after the run finished (never claiming success).
    if (inCurrent || ((finished || !hasCurrent) && !inUpdates)) {
      delete runs[agent]
    }
  }
  const runsChanged = Object.keys(runs).length !== Object.keys(host.runs).length
  const staleUpdated = host.updated !== undefined && updates.some((u) => host.updated?.[u.agent])
  if (
    !runsChanged &&
    !staleUpdated &&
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
    updates,
    ...(channelLags.length > 0 ? { channelLags } : {}),
    runs,
    done: host.done,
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
  const done = { ...host.done, [agent]: target }
  if (
    refreshed &&
    host.updates.some((update) => update.agent === agent && observedInstall(update, target))
  ) {
    return { ...host, runs, done }
  }
  return {
    updates: host.updates.filter((u) => u.agent !== agent),
    ...(host.channelLags?.length ? { channelLags: host.channelLags } : {}),
    runs,
    done,
    updated: { ...host.updated, [agent]: true }
  }
}
