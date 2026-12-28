import { useSyncExternalStore } from 'react'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdateAgent,
  type AgentCliUpdateRunResult
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS,
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  agentCliUpdateRunAfter,
  callAgentCliUpdateRun,
  mergeAgentCliRows,
  type AgentCliUpdateRun,
  type AgentCliUpdateRunAnswer
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { agentCliUpdateRun, agentCliUpdatesCheck } from './agent-cli-update-operations'
import {
  checkUnansweredRun,
  clearHostUpdateEventState,
  dropActiveOwnRun,
  followLostRuns,
  forgetUnansweredRun,
  reattachLostRuns,
  recheckAfterOwnRunAnswer,
  startActiveOwnRun,
  stopFollowingLostRuns,
  subscribeUpdateFinishEvents,
  type ActiveOwnRun,
  type CheckAttempt
} from './host-agent-cli-lost-runs'
import {
  applyHostCliCheckAnswer,
  applyHostCliRunSuccess,
  clearDoneUpdates,
  createHostEntry,
  EMPTY_HOST_AGENT_CLI_UPDATES,
  filterStaleCheckAnswer,
  isBusyRun,
  settleLostRunsAfterCheck,
  snapshotLostRuns,
  withRunState,
  type HostAgentCliUpdates,
  type HostEntry,
  type InFlightCheck
} from './host-agent-cli-updates-state'
import { hostOrcaUpdateKeyOwnedBy } from './host-orca-update-transport'
import { createListenerSet } from '../../../../../src/shared/collections/listener-set'

// Reopening Edit computer soon after reuses the answer; the host reads up to 17 CLI versions per check.
const CHECK_REUSE_MS = 10_000

// Kept per paired computer while the app runs, so leaving Edit computer never orphans a run.
const entries = new Map<string, HostEntry>()
const listeners = createListenerSet()

function entryFor(hostId: string): HostEntry {
  let entry = entries.get(hostId)
  if (!entry) {
    entry = createHostEntry()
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
    listeners.notify()
  }
}

const writeRun = (
  hostId: string,
  entry: HostEntry,
  agent: AgentCliUpdateAgent,
  run: AgentCliUpdateRun
) => write(hostId, entry, (host) => withRunState(host, agent, run))

const forceCheckFor =
  (hostId: string, entry: HostEntry, fallbackClient: RpcClient) => (): CheckAttempt =>
    checkEntry(hostId, entry, entry.client ?? fallbackClient, true).attempt

const isCurrentEntry = (hostId: string, entry: HostEntry) => (): boolean =>
  entries.get(hostId) === entry

/** Follows agent CLI update finishes on a computer while a screen showing them is mounted. */
export function subscribeHostAgentCliUpdateEvents(hostId: string, client: RpcClient): () => void {
  const entry = entryFor(hostId)
  entry.client = client
  return subscribeUpdateFinishEvents(
    entry.events,
    client,
    forceCheckFor(hostId, entry, client),
    isCurrentEntry(hostId, entry)
  )
}

/** Asks the computer which of the user's own CLIs are behind; a check still on its way is shared. */
export function checkHostAgentCliUpdates(
  hostId: string,
  client: RpcClient,
  options: { force?: boolean } = {}
): Promise<void> {
  return checkEntry(hostId, entryFor(hostId), client, options.force === true).promise
}

/**
 * Asks about one agent's CLI as its model list opens, with Orca's newest model list. A check of every
 * CLI under way or just made answers it too.
 */
export function checkHostAgentCliUpdate(
  hostId: string,
  client: RpcClient,
  agent: AgentCliUpdateAgent
): void {
  const entry = entryFor(hostId)
  const sentClock = Date.now()
  const askedAt = Math.max(entry.checkedAt, entry.agentCheckedAt.get(agent) ?? 0)
  if (entry.check || sentClock - askedAt < CHECK_REUSE_MS) {
    return
  }
  entry.agentCheckedAt.set(agent, Infinity)
  const sentAt = entry.revision
  void agentCliUpdatesCheck
    .request(
      client,
      { agents: [agent], refreshModelList: true },
      { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
    )
    .then((reply) => {
      const answer = agentCliUpdatesCheck.interpret(reply)
      entry.agentCheckedAt.set(agent, sentClock)
      // A check of every CLI sent since knows more.
      if (entry.checkedAt > sentClock) {
        return
      }
      const { updates, channelLags } = filterStaleCheckAnswer(answer, entry.updatedAt, sentAt)
      const asked = new Set([agent])
      write(hostId, entry, (host) =>
        applyHostCliCheckAnswer(
          host,
          answer.current,
          mergeAgentCliRows(host.updates, updates, asked),
          mergeAgentCliRows(host.channelLags ?? [], channelLags, asked),
          [],
          sentClock
        )
      )
    })
    .catch(() => {
      entry.agentCheckedAt.delete(agent)
    })
}

function checkEntry(
  hostId: string,
  entry: HostEntry,
  client: RpcClient,
  force: boolean,
  attempt: CheckAttempt = { phase: 'queued' }
): InFlightCheck {
  if (entries.get(hostId) !== entry) {
    return { promise: Promise.resolve(), attempt }
  }
  entry.client = client
  if (entry.events.unanswered.size > 0) {
    reattachLostRuns(
      entry.events,
      client,
      forceCheckFor(hostId, entry, client),
      isCurrentEntry(hostId, entry)
    )
  }
  if (entry.check) {
    if (!force) {
      return entry.check
    }
    if (!entry.forced) {
      const promise = entry.check.promise.then(() => {
        entry.forced = null
        return checkEntry(hostId, entry, entry.client ?? client, true, attempt).promise
      })
      entry.forced = { promise, attempt }
    }
    return entry.forced
  }
  if (!force && Date.now() - entry.checkedAt < CHECK_REUSE_MS) {
    return { promise: Promise.resolve(), attempt }
  }
  attempt.phase = 'reading'
  const sentClock = Date.now()
  entry.checkedAt = sentClock
  const sentAt = entry.revision
  const lost = snapshotLostRuns(entry.events.unanswered)
  const promise = agentCliUpdatesCheck
    .request(
      client,
      { agents: [...AGENT_CLI_UPDATE_AGENTS] },
      { timeoutMs: AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS }
    )
    .then((reply) => {
      const answer = agentCliUpdatesCheck.interpret(reply)
      attempt.phase = 'succeeded'
      const { updates, channelLags } = filterStaleCheckAnswer(answer, entry.updatedAt, sentAt)
      if (settleLostRunsAfterCheck(entry.events.unanswered, lost, answer.current, sentClock)) {
        stopFollowingLostRuns(entry.events)
      }
      write(hostId, entry, (host) =>
        applyHostCliCheckAnswer(host, answer.current, updates, channelLags, lost, sentClock)
      )
    })
    .catch(() => {
      entry.checkedAt = 0
      attempt.phase = 'failed'
      if (attempt.retryOnFailure) {
        attempt.retry = checkEntry(hostId, entry, entry.client ?? client, true).attempt
      }
    })
    .finally(() => {
      entry.check = null
    })
  entry.check = { promise, attempt }
  return entry.check
}

function settleRun(
  hostId: string,
  entry: HostEntry,
  agent: AgentCliUpdateAgent,
  result: AgentCliUpdateRunResult,
  target: string,
  initial: CheckAttempt | null
): AgentCliUpdateRun | null {
  const failed = agentCliUpdateRunAfter(result, Date.now())
  if (failed) {
    writeRun(hostId, entry, agent, failed)
    return failed
  }
  const finishCheck = initial?.retry ?? initial
  entry.updatedAt.set(agent, {
    revision: ++entry.revision,
    finishTarget: finishCheck?.phase === 'reading' ? target : undefined
  })
  write(hostId, entry, (host) =>
    applyHostCliRunSuccess(host, agent, target, finishCheck?.phase === 'succeeded')
  )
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
  if (isBusyRun(entry.state.runs[agent])) {
    return false
  }
  entry.client = client
  const target = entry.state.updates.find((u) => u.agent === agent)?.latestVersion ?? ''
  forgetUnansweredRun(entry.events, agent)
  writeRun(hostId, entry, agent, { phase: 'queued' })
  const release = await entry.slots.acquire(0)
  if (entries.get(hostId) !== entry) {
    release()
    return false
  }
  writeRun(hostId, entry, agent, { phase: 'running' })
  const activeRun = startActiveOwnRun(entry.events, agent)
  const { result, late, answered } = await callAgentCliUpdateRun(() =>
    agentCliUpdateRun
      .request(
        client,
        { agent },
        { timeoutMs: 30_000, responseTimeoutMs: AGENT_CLI_UPDATE_RUN_TIMEOUT_MS }
      )
      .then((reply) => agentCliUpdateRun.interpret(reply))
  ).finally(release)
  if (entries.get(hostId) !== entry) {
    dropActiveOwnRun(entry.events, agent, activeRun)
    return false
  }
  const settled = settleRun(hostId, entry, agent, result, target, activeRun.finishEventCheck)
  if (late && settled) {
    markUnanswered(hostId, entry, client, agent, settled, activeRun)
    void late.then((answer) => {
      const stillSameRun =
        entries.get(hostId) === entry && entry.events.activeOwnRuns.get(agent) === activeRun
      dropActiveOwnRun(entry.events, agent, activeRun)
      if (!stillSameRun || !answer.answered) {
        return
      }
      const currentRun = entry.state.runs[agent]
      if (currentRun === settled || (currentRun === undefined && answer.result.ok)) {
        settleAnswer(hostId, entry, client, agent, answer, target, activeRun)
      }
    })
  } else if (!answered && settled) {
    dropActiveOwnRun(entry.events, agent, activeRun)
    markUnanswered(hostId, entry, client, agent, settled, activeRun)
  } else {
    dropActiveOwnRun(entry.events, agent, activeRun)
    recheckAfterOwnRunAnswer(entry.events, agent, activeRun, forceCheckFor(hostId, entry, client))
  }
  return settled !== null && answered && !late
}

function settleAnswer(
  hostId: string,
  entry: HostEntry,
  client: RpcClient,
  agent: AgentCliUpdateAgent,
  answer: AgentCliUpdateRunAnswer,
  target: string,
  activeRun: ActiveOwnRun
): void {
  forgetUnansweredRun(entry.events, agent)
  settleRun(hostId, entry, agent, answer.result, target, activeRun.finishEventCheck)
  recheckAfterOwnRunAnswer(entry.events, agent, activeRun, forceCheckFor(hostId, entry, client))
}

function markUnanswered(
  hostId: string,
  entry: HostEntry,
  client: RpcClient,
  agent: AgentCliUpdateAgent,
  row: AgentCliUpdateRun,
  activeRun: ActiveOwnRun
): void {
  if (entries.get(hostId) !== entry) {
    return
  }
  const recheck = forceCheckFor(hostId, entry, client)
  const initialCheck = checkUnansweredRun(entry.events, agent, row, activeRun, recheck)
  followLostRuns(entry.events, client, recheck, isCurrentEntry(hostId, entry), initialCheck)
}

/** Forgets a removed computer and the servers reached through it; a run still going settles into nothing. */
export function forgetHostAgentCliUpdates(hostId: string): void {
  const owned = [...entries].filter(([key]) => hostOrcaUpdateKeyOwnedBy(key, hostId))
  for (const [key, entry] of owned) {
    clearHostUpdateEventState(entry.events)
    entries.delete(key)
  }
  if (owned.length > 0) {
    listeners.notify()
  }
}

/** Drops last visit's "Updated to" rows, as the screen opens again. */
export function forgetDoneHostAgentCliUpdates(hostId: string): void {
  const entry = entries.get(hostId)
  if (entry) {
    write(hostId, entry, clearDoneUpdates)
  }
}

export function useHostAgentCliUpdates(hostId: string): HostAgentCliUpdates {
  const read = (): HostAgentCliUpdates => entries.get(hostId)?.state ?? EMPTY_HOST_AGENT_CLI_UPDATES
  return useSyncExternalStore(listeners.subscribe, read, read)
}
