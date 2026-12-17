import { useSyncExternalStore } from 'react'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdateAgent,
  type AgentCliUpdateRunResult
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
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
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import { PrioritySemaphore } from '../../../../../src/shared/concurrency/priority-semaphore'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { agentCliUpdateRun, agentCliUpdatesCheck } from './agent-cli-update-operations'
import { followLostRuns } from './host-agent-cli-lost-runs'

/** A computer's CLIs as Edit computer shows them; `done` keeps "Updated to" rows until the screen opens again. */
export type HostAgentCliUpdates = AgentCliUpdateHost & {
  done: Partial<Record<AgentCliUpdateAgent, string>>
  /** Agents updated during this app session; persists across Edit computer visits until a check sees them behind again. */
  updated?: Partial<Record<AgentCliUpdateAgent, true>>
}

// Reopening Edit computer soon after reuses the answer; the host reads up to 17 CLI versions per check.
const CHECK_REUSE_MS = 10_000
const EMPTY: HostAgentCliUpdates = { updates: [], runs: {}, done: {} }

/** Everything kept for one computer. Async work holds its entry, so a removed computer's late answers land nowhere. */
type HostEntry = {
  state: HostAgentCliUpdates
  check: Promise<void> | null
  /** One forced check queued behind `check`; every forced caller meanwhile shares it. */
  forced: Promise<void> | null
  refreshedRuns: string[]
  checkedAt: number
  slots: PrioritySemaphore
  /** The failed rows of runs whose answer never arrived (a dropped connection), until a check reads them. */
  unanswered: Map<AgentCliUpdateAgent, AgentCliUpdateRun>
  /** Counts landed updates; a check remembers the count it was sent at. */
  revision: number
  /** The revision each agent's update landed at, so a check sent before it can't offer it again. */
  updatedAt: Map<AgentCliUpdateAgent, number>
  /** The newest client a caller handed in; a queued check uses it, never a replaced one. */
  client: RpcClient | null
}

// Kept per paired computer while the app runs, so leaving Edit computer never orphans a run.
const entries = new Map<string, HostEntry>()
const listeners = new Set<() => void>()

function entryFor(hostId: string): HostEntry {
  let entry = entries.get(hostId)
  if (!entry) {
    entry = {
      state: EMPTY,
      check: null,
      forced: null,
      refreshedRuns: [],
      checkedAt: 0,
      slots: new PrioritySemaphore(AGENT_CLI_UPDATES_AT_ONCE),
      unanswered: new Map(),
      revision: 0,
      updatedAt: new Map(),
      client: null
    }
    entries.set(hostId, entry)
  }
  return entry
}

function write(
  hostId: string,
  entry: HostEntry,
  next: (host: HostAgentCliUpdates) => HostAgentCliUpdates
): void {
  if (entries.get(hostId) !== entry) {
    return
  }
  const updated = next(entry.state)
  if (updated !== entry.state) {
    entry.state = updated
    listeners.forEach((listener) => listener())
  }
}

function writeRun(
  hostId: string,
  entry: HostEntry,
  agent: AgentCliUpdateAgent,
  run: AgentCliUpdateRun
): void {
  write(hostId, entry, (host) => ({ ...host, runs: { ...host.runs, [agent]: run } }))
}

const busy = (run: AgentCliUpdateRun | undefined): boolean =>
  run?.phase === 'queued' || run?.phase === 'running'

/** Asks the computer which of the user's own CLIs are behind; a check still on its way is shared. */
export function checkHostAgentCliUpdates(
  hostId: string,
  client: RpcClient,
  options: { force?: boolean; runId?: string } = {}
): Promise<void> {
  return checkEntry(hostId, entryFor(hostId), client, options.force === true, options.runId)
}

function checkEntry(
  hostId: string,
  entry: HostEntry,
  client: RpcClient,
  force: boolean,
  runId?: string
): Promise<void> {
  // A computer removed meanwhile is not asked again, and never comes back into the store.
  if (entries.get(hostId) !== entry) {
    return Promise.resolve()
  }
  entry.client = client
  // The finish event and RPC reply can arrive in either order, even across a completed check.
  if (runId) {
    if (entry.refreshedRuns.includes(runId)) {
      return entry.forced ?? entry.check ?? Promise.resolve()
    }
    entry.refreshedRuns = [runId, ...entry.refreshedRuns.slice(0, 31)]
  }
  if (entry.check) {
    if (!force) {
      return entry.check
    }
    // A forced check must be asked after whatever made it necessary, not answered by an older one;
    // it reads every loss recorded before it is sent, so callers queued meanwhile share it, through
    // the newest client any of them handed in.
    entry.forced ??= entry.check.then(() => {
      entry.forced = null
      return checkEntry(hostId, entry, entry.client ?? client, true)
    })
    return entry.forced
  }
  if (!force && Date.now() - entry.checkedAt < CHECK_REUSE_MS) {
    return Promise.resolve()
  }
  const sentClock = Date.now()
  entry.checkedAt = sentClock
  const sentAt = entry.revision
  // Only runs already unanswered when this check is sent can be read from its reply.
  const lost = [...entry.unanswered]
  const check = agentCliUpdatesCheck
    .request(
      client,
      { agents: [...AGENT_CLI_UPDATE_AGENTS] },
      { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
    )
    .then((reply) => {
      // An update that landed after this check was sent is newer than the check's answer.
      const answer = agentCliUpdatesCheck.interpret(reply)
      const updates = answer.updates.filter(
        (update) => (entry.updatedAt.get(update.agent) ?? 0) <= sentAt
      )
      const channelLags = (answer.channelLags ?? []).filter(
        (lag) => (entry.updatedAt.get(lag.agent) ?? 0) <= sentAt
      )
      for (const [agent, row] of lost) {
        // Still offered, the run may be going on; a later check reads how it ended.
        if (entry.unanswered.get(agent) === row && !updates.some((u) => u.agent === agent)) {
          entry.unanswered.delete(agent)
        }
      }
      write(hostId, entry, (host) => {
        const runs = { ...agentCliUpdateRunsAfterCheck(host.runs, answer.current, sentClock) }
        // A run whose answer was lost is unknown, not failed: once the computer no longer offers that
        // update the row goes (its CLI may have updated, or no longer reads), never claiming success.
        // Only that run's own row goes; a retry's failure since then is the host's real answer.
        for (const [agent, row] of lost) {
          if (runs[agent] === row && !updates.some((u) => u.agent === agent)) {
            delete runs[agent]
          }
        }
        const runsChanged = Object.keys(runs).length !== Object.keys(host.runs).length
        const staleUpdated =
          host.updated !== undefined && updates.some((u) => host.updated?.[u.agent])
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
      })
    })
    .catch(() => {
      // A failed check must not hold off the next one.
      entry.refreshedRuns = []
      entry.checkedAt = 0
    })
    .finally(() => {
      entry.check = null
    })
  entry.check = check
  return check
}

/** Records a run's answer; returns the failed row it wrote, or null when the update landed. */
function settleRun(
  hostId: string,
  entry: HostEntry,
  agent: AgentCliUpdateAgent,
  result: AgentCliUpdateRunResult,
  /** The version the run was started for; a check meanwhile may have moved the offer on. */
  target: string
): AgentCliUpdateRun | null {
  const failed = agentCliUpdateRunAfter(result, Date.now())
  if (failed) {
    writeRun(hostId, entry, agent, failed)
    return failed
  }
  entry.revision += 1
  entry.updatedAt.set(agent, entry.revision)
  write(hostId, entry, (host) => {
    const runs = { ...host.runs }
    delete runs[agent]
    return {
      updates: host.updates.filter((u) => u.agent !== agent),
      ...(host.channelLags?.length ? { channelLags: host.channelLags } : {}),
      runs,
      done: { ...host.done, [agent]: target },
      updated: { ...host.updated, [agent]: true }
    }
  })
  return null
}

/**
 * Runs one CLI's update on the computer, at most a few at a time; a second tap while queued does nothing.
 * Resolves true when the computer answered in time that the update failed.
 */
export async function runHostAgentCliUpdate(
  hostId: string,
  client: RpcClient,
  agent: AgentCliUpdateAgent
): Promise<boolean> {
  const entry = entryFor(hostId)
  if (busy(entry.state.runs[agent])) {
    return false
  }
  entry.client = client
  const target = entry.state.updates.find((u) => u.agent === agent)?.latestVersion ?? ''
  entry.unanswered.delete(agent)
  writeRun(hostId, entry, agent, { phase: 'queued' })
  const release = await entry.slots.acquire(0)
  writeRun(hostId, entry, agent, { phase: 'running' })
  const { result, late, answered } = await callAgentCliUpdateRun(() =>
    agentCliUpdateRun
      .request(
        client,
        { agent },
        { timeoutMs: 30_000, responseTimeoutMs: AGENT_CLI_UPDATE_RUN_TIMEOUT_MS }
      )
      .then((reply) => agentCliUpdateRun.interpret(reply))
  ).finally(release)
  const settled = settleRun(hostId, entry, agent, result, target)
  if (late && settled) {
    // The ceiling only means the answer is late: a later one from the host still decides the row
    // unless something replaced it.
    markUnanswered(hostId, entry, client, agent, settled)
    void late.then((answer) => {
      if (entry.state.runs[agent] === settled) {
        if (answer.answered) {
          settleRun(hostId, entry, agent, answer.result, target)
          void checkEntry(hostId, entry, entry.client ?? client, true, answer.result.runId)
        } else {
          markUnanswered(hostId, entry, client, agent, settled)
        }
      }
    })
  } else if (!answered && settled) {
    markUnanswered(hostId, entry, client, agent, settled)
  } else {
    // An answered run reads the rest again: another client may have updated a CLI meanwhile.
    void checkEntry(hostId, entry, entry.client ?? client, true, result.runId)
  }
  // A late or unanswered run isn't a failure yet; the row says so when it is.
  return settled !== null && answered && !late
}

/** The run may still be going there; the check once it finishes settles the row. */
function markUnanswered(
  hostId: string,
  entry: HostEntry,
  client: RpcClient,
  agent: AgentCliUpdateAgent,
  row: AgentCliUpdateRun
): void {
  entry.unanswered.set(agent, row)
  const recheck = (runId?: string) =>
    void checkEntry(hostId, entry, entry.client ?? client, true, runId)
  followLostRuns(entry, client, recheck)
  recheck()
}

/** Forgets a removed computer; a run still going settles into nothing. */
export function forgetHostAgentCliUpdates(hostId: string): void {
  entries.get(hostId)?.unanswered.clear()
  if (entries.delete(hostId)) {
    listeners.forEach((listener) => listener())
  }
}

/** Drops last visit's "Updated to" rows, as the screen opens again. */
export function forgetDoneHostAgentCliUpdates(hostId: string): void {
  const entry = entries.get(hostId)
  if (entry) {
    write(hostId, entry, (host) =>
      Object.keys(host.done).length === 0 ? host : { ...host, done: {} }
    )
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useHostAgentCliUpdates(hostId: string): HostAgentCliUpdates {
  const read = (): HostAgentCliUpdates => entries.get(hostId)?.state ?? EMPTY
  return useSyncExternalStore(subscribe, read, read)
}
