import { compareAppVersions } from '../../app-lifecycle/identity/app-version'
import { withTimeout } from '../../concurrency/promise-timeout-fallback'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliChannelLag,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateCheckResult,
  type AgentCliUpdateRunResult,
  type AgentCliUpdateStopReason
} from './agent-cli-update'
import { errorMessage } from '../../errors/error-message'

// Above the host's updater limit; one queued there behind other clients' updates can pass it, and its later answer still settles the row.
export const AGENT_CLI_UPDATE_RUN_TIMEOUT_MS = 32 * 60_000
// The host runs three --version probes (5s cap each, some read twice) at a time; 17 agents plus
// release lookups can approach a minute.
export const AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS = 2 * 60_000
// Each update installs a whole CLI (often through npm); dozens at once would swamp the host.
export const AGENT_CLI_UPDATES_AT_ONCE = 3

export type AgentCliUpdateRun =
  /** Waiting for one of the host's few update slots. */
  | { phase: 'queued' }
  | { phase: 'running' }
  | {
      phase: 'failed'
      /** Capped by the host, so the failure view can show all of it. */
      output: string
      stopReason?: AgentCliUpdateStopReason
      /** What Orca ran; absent when nothing ran. */
      command?: string
      /** The release it aimed for; absent when unread or the host predates it. */
      latestVersion?: string
      finishedAt: number
    }

/** One host's answer about the user's own agent CLIs, and the updates run there from this client. */
export type AgentCliUpdateHost = {
  updates: readonly AgentCliUpdate[]
  /** Models lagging behind the user's install channel; omitted when empty. */
  channelLags?: readonly AgentCliChannelLag[]
  runs: Partial<Record<AgentCliUpdateAgent, AgentCliUpdateRun>>
  /** Agents updated during this app session; cleared if a later check sees them behind again. */
  updated?: Partial<Record<AgentCliUpdateAgent, true>>
  /** Versions last read of agents with no update on offer. */
  installed?: AgentCliUpdateCheckResult['installed']
}

/** `installed` after an answer about the `asked` agents; the same object when nothing changed. */
export function agentCliInstalledAfter(
  installed: AgentCliUpdateHost['installed'],
  answer: AgentCliUpdateHost['installed'],
  asked: Iterable<AgentCliUpdateAgent>
): AgentCliUpdateHost['installed'] {
  const next = { ...installed }
  let changed = false
  for (const agent of asked) {
    changed ||= next[agent] !== answer?.[agent]
    next[agent] = answer?.[agent]
  }
  return changed ? next : installed
}

export type AgentCliUpdateHostRow = {
  agent: AgentCliUpdateAgent
  update: AgentCliUpdate | null
  run: AgentCliUpdateRun | null
}

export function sameAgentCliUpdates(
  a: readonly AgentCliUpdate[],
  b: readonly AgentCliUpdate[],
  channelLagsA?: readonly AgentCliChannelLag[],
  channelLagsB?: readonly AgentCliChannelLag[]
): boolean {
  return (
    a.length === b.length &&
    a.every((update, index) => {
      const other = b[index]
      return (
        other?.agent === update.agent &&
        other.installedVersion === update.installedVersion &&
        other.latestVersion === update.latestVersion &&
        other.command === update.command &&
        other.message === update.message &&
        other.runnable === update.runnable &&
        other.automaticOnceChosen === update.automaticOnceChosen &&
        JSON.stringify(other.models ?? []) === JSON.stringify(update.models ?? [])
      )
    }) &&
    JSON.stringify(channelLagsA ?? []) === JSON.stringify(channelLagsB ?? [])
  )
}

/** The failed row a run's answer leaves, or null when the update landed. */
export function agentCliUpdateRunAfter(
  result: AgentCliUpdateRunResult,
  finishedAt: number,
  /** The release on offer when it started, for a host or a dropped call that names none. */
  offered?: string
): AgentCliUpdateRun | null {
  if (result.ok) {
    return null
  }
  const latestVersion = result.latestVersion ?? offered
  return {
    phase: 'failed',
    output: result.output,
    ...(result.stopReason ? { stopReason: result.stopReason } : {}),
    ...(result.command ? { command: result.command } : {}),
    ...(latestVersion ? { latestVersion } : {}),
    finishedAt
  }
}

/** A run's result, and whether the host itself gave it; a dropped call or the ceiling did not. */
export type AgentCliUpdateRunAnswer = { result: AgentCliUpdateRunResult; answered: boolean }

/**
 * Calls `agentCliUpdate.run` under the client ceiling. `late` is set when the ceiling answered
 * first, so the caller can still settle the row with whatever comes after, including a drop.
 */
export async function callAgentCliUpdateRun(
  run: () => Promise<AgentCliUpdateRunResult>
): Promise<AgentCliUpdateRunAnswer & { late: Promise<AgentCliUpdateRunAnswer> | null }> {
  const timedOut: AgentCliUpdateRunAnswer = {
    result: {
      ok: false,
      output: `The update did not finish within ${AGENT_CLI_UPDATE_RUN_TIMEOUT_MS / 60_000} minutes.`
    },
    answered: false
  }
  const call = run().then(
    (result): AgentCliUpdateRunAnswer => ({ result, answered: true }),
    (error: unknown): AgentCliUpdateRunAnswer => ({
      result: { ok: false, output: errorMessage(error) },
      answered: false
    })
  )
  // Some transports ignore a request timeout, so an updater that never exits would leave the row running for good.
  const first = await withTimeout(call, AGENT_CLI_UPDATE_RUN_TIMEOUT_MS, timedOut)
  return { ...first, late: first === timedOut ? call : null }
}

/**
 * The runs left once a check sent at `sentAt` read `current` agents at their latest release: their
 * failures from before it are settled (e.g. the CLI was fixed or updated elsewhere). Unchanged runs
 * come back as the same object; an older host's answer has no `current` and drops nothing.
 */
export function agentCliUpdateRunsAfterCheck(
  runs: AgentCliUpdateHost['runs'],
  current: readonly AgentCliUpdateAgent[] | undefined,
  sentAt: number
): AgentCliUpdateHost['runs'] {
  const settled = (current ?? []).filter((agent) => {
    const run = runs[agent]
    return run?.phase === 'failed' && run.finishedAt <= sentAt
  })
  if (settled.length === 0) {
    return runs
  }
  const next = { ...runs }
  settled.forEach((agent) => delete next[agent])
  return next
}

/** Every update offered or run on a host, in the agent list's order. */
export function agentCliUpdateHostRows(host: AgentCliUpdateHost): AgentCliUpdateHostRow[] {
  return AGENT_CLI_UPDATE_AGENTS.filter(
    (agent) => host.runs[agent] || host.updates.some((update) => update.agent === agent)
  ).map((agent) => ({
    agent,
    update: host.updates.find((update) => update.agent === agent) ?? null,
    run: host.runs[agent] ?? null
  }))
}

/** `row` as an offer: a failure to reach an older release says nothing about the one offered now. */
export function agentCliUpdateOfferedRow<Row extends AgentCliUpdateHostRow>(row: Row): Row {
  const { update, run } = row
  return update &&
    run?.phase === 'failed' &&
    run.latestVersion !== undefined &&
    compareAppVersions(update.latestVersion, run.latestVersion) > 0
    ? { ...row, run: null }
    : row
}

export function agentCliUpdateBusy(row: Pick<AgentCliUpdateHostRow, 'run'>): boolean {
  return row.run?.phase === 'running' || row.run?.phase === 'queued'
}

/** Rows Update all may start: offered, runnable and not already queued or running. */
export function agentCliUpdateStartable(row: AgentCliUpdateHostRow): boolean {
  return row.update?.runnable === true && !agentCliUpdateBusy(row)
}
