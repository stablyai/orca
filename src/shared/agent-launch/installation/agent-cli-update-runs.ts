import { withTimeout } from '../../concurrency/promise-timeout-fallback'
import { compareAppVersions, isValidAppVersion } from '../../app-lifecycle/identity/app-version'
import {
  AGENT_CLI_UPDATE_AGENTS,
  type AgentCliUpdate,
  type AgentCliUpdateAgent,
  type AgentCliUpdateRunResult
} from './agent-cli-update'

// Above the host's ten-minute updater limit plus its waits before and after; a later answer still settles the row.
export const AGENT_CLI_UPDATE_RUN_TIMEOUT_MS = 12 * 60_000
// The host runs three --version probes (5s cap each, some read twice) at a time; 17 agents plus
// release lookups can approach a minute.
export const AGENT_CLI_UPDATE_CHECK_TIMEOUT_MS = 2 * 60_000
// Each update installs a whole CLI (often through npm); dozens at once would swamp the host.
export const AGENT_CLI_UPDATES_AT_ONCE = 3

export type AgentCliUpdateRun =
  /** Waiting for one of the host's few update slots. */
  | { phase: 'queued'; attempt?: number }
  | { phase: 'running'; attempt?: number }
  | { phase: 'verified'; attempt?: number; version?: string }
  | { phase: 'legacy-complete'; attempt?: number }
  | {
      phase: 'failed'
      attempt?: number
      unknown?: true
      blocked?: true
      targetVersion?: string
      /** Capped by the host, so the failure view can show all of it. */
      output: string
      /** What Orca ran; absent when nothing ran. */
      command?: string
      finishedAt: number
    }

/** One host's answer about the user's own agent CLIs, and the updates run there from this client. */
export type AgentCliUpdateHost = {
  updates: readonly AgentCliUpdate[]
  runs: Partial<Record<AgentCliUpdateAgent, AgentCliUpdateRun>>
  /** Agents updated during this app session; cleared if a later check sees them behind again. */
  updated?: Partial<Record<AgentCliUpdateAgent, true>>
}

export type AgentCliUpdateHostRow = {
  agent: AgentCliUpdateAgent
  update: AgentCliUpdate | null
  run: AgentCliUpdateRun | null
}

export function sameAgentCliUpdates(
  a: readonly AgentCliUpdate[],
  b: readonly AgentCliUpdate[]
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
        other.runnable === update.runnable &&
        JSON.stringify(other.models ?? []) === JSON.stringify(update.models ?? [])
      )
    })
  )
}

/** The failed row a run's answer leaves, or null when the update landed. */
export function agentCliUpdateRunAfter(
  result: AgentCliUpdateRunResult,
  finishedAt: number
): AgentCliUpdateRun | null {
  if (result.ok) {
    return null
  }
  return {
    phase: 'failed',
    output: result.output,
    ...(result.command ? { command: result.command } : {}),
    ...(result.blocked ? { blocked: true } : {}),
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
      result: { ok: false, output: error instanceof Error ? error.message : String(error) },
      answered: false
    })
  )
  // Some transports ignore a request timeout, so an updater that never exits would leave the row running for good.
  const first = await withTimeout(call, AGENT_CLI_UPDATE_RUN_TIMEOUT_MS, timedOut)
  return { ...first, late: first === timedOut ? call : null }
}

/**
 * The runs left once a check sent at `sentAt` read `current` agents at their latest release: their
 * answered failures from before it are settled (e.g. the CLI was fixed or updated elsewhere). A
 * version read is not proof an updater stopped, so a lost reply or a blocked run stays. Unchanged
 * runs come back as the same object; an older host's answer has no `current` and drops nothing.
 */
export function agentCliUpdateRunsAfterCheck(
  runs: AgentCliUpdateHost['runs'],
  current: readonly AgentCliUpdateAgent[] | undefined,
  sentAt: number
): AgentCliUpdateHost['runs'] {
  const settled = (current ?? []).filter((agent) => {
    const run = runs[agent]
    // A blocked run's updater may still be running, so its restart guidance stays.
    return run?.phase === 'failed' && !run.blocked && !run.unknown && run.finishedAt <= sentAt
  })
  if (settled.length === 0) {
    return runs
  }
  const next = { ...runs }
  settled.forEach((agent) => delete next[agent])
  return next
}

/**
 * Whether `update` starts from a version a failed attempt already aimed for: the host offers a newer
 * release, so the attempt has nothing left to retry, though its own outcome may still be open.
 */
export function agentCliUpdatePastFailedAttempt(
  run: AgentCliUpdateRun | null | undefined,
  update: AgentCliUpdate | null | undefined
): boolean {
  return (
    run?.phase === 'failed' &&
    !!run.targetVersion &&
    isValidAppVersion(run.targetVersion) &&
    !!update &&
    isValidAppVersion(update.installedVersion) &&
    compareAppVersions(update.installedVersion, run.targetVersion) >= 0
  )
}

/** Every update offered or run on a host, in the agent list's order. */
export function agentCliUpdateHostRows(host: AgentCliUpdateHost): AgentCliUpdateHostRow[] {
  return AGENT_CLI_UPDATE_AGENTS.filter(
    (agent) =>
      (host.runs[agent] &&
        host.runs[agent]?.phase !== 'verified' &&
        host.runs[agent]?.phase !== 'legacy-complete') ||
      host.updates.some((update) => update.agent === agent)
  ).map((agent) => ({
    agent,
    update: host.updates.find((update) => update.agent === agent) ?? null,
    run: host.runs[agent] ?? null
  }))
}

export function agentCliUpdateBusy(row: Pick<AgentCliUpdateHostRow, 'run'>): boolean {
  return row.run?.phase === 'running' || row.run?.phase === 'queued'
}

/** Rows Update all may start: offered, runnable and not already queued or running. */
export function agentCliUpdateStartable(row: AgentCliUpdateHostRow): boolean {
  return (
    row.update?.runnable === true &&
    !agentCliUpdateBusy(row) &&
    !(row.run?.phase === 'failed' && (row.run.blocked || row.run.unknown))
  )
}
