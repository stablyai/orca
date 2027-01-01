import {
  isAgentSessionProcessIdentity,
  type AgentSessionProcessIdentity
} from './agent-session-record'
import type { AgentSessionDeathEvidence } from './leases/agent-session-death-evidence'
import { isPositiveSafeInteger } from '../../validation/positive-safe-integer'

/** Which terminal-host daemon start holds a relayed run, pid-reuse-safe. */
export type AgentSessionRunDaemon = {
  /** Random per daemon start: its hello `launchNonce`. */
  instance: string
  pid: number
  startedAtMs: number
}

/**
 * Where the run at `fence` started: in this app (it ends with the app), or under one daemon start
 * (only that daemon says whether it still runs). Owner release never clears it; only the next run's
 * process commit replaces it.
 */
export type AgentSessionRunPlacement =
  | { fence: number; kind: 'direct' }
  | {
      fence: number
      kind: 'relayed'
      /** First fence of this run, retained across repeated reattachments before owner proof. */
      launchFence?: number
      relayId: string
      daemon: AgentSessionRunDaemon
      /** The run's agent process, kept here because owner release clears the lease's copy. */
      agent: AgentSessionProcessIdentity
      /** A pooled run's own commands on its shared agent (its lease id), so a later app cleans them. */
      workload?: string
      /** Orca proved this run's agent root exited (exit-observed, pid-absent, or identity-mismatch). */
      rootExited?: true
      /** Relay connection dropped before exit was observed (`hostFault`/`outcomeLost`); never infer exit from deathEvidence. */
      outcomeLost?: true
      /** Its daemon stopped the agent once all its work had ended; the daemon may be gone since. */
      idleStopped?: true
    }

/** What a launch knows before the process commit adds the fence and the agent's identity. */
export type AgentSessionRunPlacementLaunch =
  | { kind: 'direct' }
  | {
      kind: 'relayed'
      relayId: string
      daemon: AgentSessionRunDaemon
      workload?: string
      /** A shared agent's start time captured at server start, backfilled if the chat's read missed it. */
      agentStartTimeMs?: number
    }

const shortString = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256

function runDaemon(value: unknown): value is AgentSessionRunDaemon {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is checked below.
  const daemon = value as Partial<AgentSessionRunDaemon>
  return (
    shortString(daemon.instance) &&
    isPositiveSafeInteger(daemon.pid) &&
    typeof daemon.startedAtMs === 'number' &&
    Number.isFinite(daemon.startedAtMs)
  )
}

/**
 * The record's last run placement, or null when absent or malformed (read as a run that ended with
 * its app). A bad placement never makes the whole record unreadable.
 */
export function agentSessionRunPlacement(record: {
  lastRunPlacement?: unknown
}): AgentSessionRunPlacement | null {
  const value = record.lastRunPlacement
  if (typeof value !== 'object' || value === null) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each field is checked below.
  const placement = value as Record<string, unknown>
  const fence = placement.fence
  if (typeof fence !== 'number' || !Number.isSafeInteger(fence)) {
    return null
  }
  if (placement.kind === 'direct') {
    return { fence, kind: 'direct' }
  }
  return placement.kind === 'relayed' &&
    shortString(placement.relayId) &&
    runDaemon(placement.daemon) &&
    isAgentSessionProcessIdentity(placement.agent)
    ? {
        fence,
        kind: 'relayed',
        ...(isPositiveSafeInteger(placement.launchFence) && placement.launchFence <= fence
          ? { launchFence: placement.launchFence }
          : {}),
        relayId: placement.relayId,
        daemon: placement.daemon,
        agent: placement.agent,
        ...(shortString(placement.workload) ? { workload: placement.workload } : {}),
        ...(placement.rootExited === true ? { rootExited: true as const } : {}),
        ...(placement.outcomeLost === true ? { outcomeLost: true as const } : {}),
        ...(placement.idleStopped === true ? { idleStopped: true as const } : {})
      }
    : null
}

/** The first fence of the live run at `fence`: a reattached relayed run keeps the fence it launched
 *  at, so what its agent did before the reattach is still its own. Otherwise `fence` itself. */
export function agentSessionRunLaunchFence(
  record: { lastRunPlacement?: unknown } | null | undefined,
  fence: number
): number {
  const run = record ? agentSessionRunPlacement(record) : null
  return run?.kind === 'relayed' && run.fence === fence && !run.rootExited && !run.outcomeLost
    ? (run.launchFence ?? fence)
    : fence
}

/** Whether persisted death evidence independently proves the agent root at `fence` is absent (pre-upgrade `exit-observed` could come from a lost relay). */
export function deathEvidenceProvesRelayedRootExit(
  deathEvidence: Pick<AgentSessionDeathEvidence, 'kind' | 'ownerFence'> | null | undefined,
  fence: number
): boolean {
  return (
    deathEvidence?.ownerFence === fence &&
    (deathEvidence.kind === 'pid-absent' || deathEvidence.kind === 'identity-mismatch')
  )
}

/** Whether death evidence is about the run at `fence`, not another start; evidence without a fence (older builds) ends any run. */
export function deathEvidenceEndsRun(
  deathEvidence: Pick<AgentSessionDeathEvidence, 'ownerFence'> | null | undefined,
  fence: number
): boolean {
  return (
    !!deathEvidence &&
    (deathEvidence.ownerFence === undefined || deathEvidence.ownerFence === fence)
  )
}

/** Record proven root exit on a non-pooled relayed run so an unreachable old daemon never wedges restarts. */
export function withRelayedRunRootExited<R extends { lastRunPlacement?: unknown }>(
  record: R,
  fence: number
): R {
  const placement = agentSessionRunPlacement(record)
  if (
    placement?.kind !== 'relayed' ||
    placement.workload ||
    placement.fence !== fence ||
    placement.rootExited === true ||
    placement.outcomeLost === true
  ) {
    return record
  }
  return { ...record, lastRunPlacement: { ...placement, rootExited: true as const } }
}

/** Mark a relayed run whose connection dropped before exit was observed so deathEvidence is not mistaken for proven exit. */
export function withRelayedRunOutcomeLost<R extends { lastRunPlacement?: unknown }>(
  record: R,
  fence: number
): R {
  const placement = agentSessionRunPlacement(record)
  return placement?.kind === 'relayed' &&
    !placement.workload &&
    placement.fence === fence &&
    placement.rootExited !== true &&
    placement.outcomeLost !== true
    ? { ...record, lastRunPlacement: { ...placement, outcomeLost: true as const } }
    : record
}

export function withRelayedRunIdleStopped<R extends { lastRunPlacement?: unknown }>(
  record: R,
  instance: string,
  relayId: string
): R {
  const placement = agentSessionRunPlacement(record)
  return placement?.kind === 'relayed' &&
    placement.daemon.instance === instance &&
    placement.relayId === relayId &&
    !placement.idleStopped
    ? { ...record, lastRunPlacement: { ...placement, idleStopped: true as const } }
    : record
}

/** Forget which runtime held a relayed run once it is settled, so later launches don't recover it again. */
export function withoutRelayedRunRuntime<R extends { lastRunPlacement?: unknown }>(
  record: R,
  fence: number
): R {
  const placement = agentSessionRunPlacement(record)
  if (placement?.kind !== 'relayed' || placement.fence !== fence || !placement.agent.runtime) {
    return record
  }
  const { runtime: _runtime, ...agent } = placement.agent
  return { ...record, lastRunPlacement: { ...placement, agent } }
}

/** Whether Orca already observed or proved this non-pooled relayed run's agent root exited. */
export function relayedPlacementRootExited(
  record: {
    lease?: {
      ownerProcess: AgentSessionProcessIdentity | null
      deathEvidence?: Pick<AgentSessionDeathEvidence, 'kind' | 'ownerFence'> | null
    }
    ownerObservation?: {
      ownerProcess: AgentSessionProcessIdentity | null
      deathEvidence?: Pick<AgentSessionDeathEvidence, 'kind' | 'ownerFence'> | null
    }
  },
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
): boolean {
  if (placement.workload || placement.outcomeLost === true) {
    return false
  }
  if (placement.rootExited === true) {
    return true
  }
  const owner = record.lease?.ownerProcess ?? record.ownerObservation?.ownerProcess ?? null
  if (owner !== null) {
    return false
  }
  const deathEvidence =
    record.lease?.deathEvidence ?? record.ownerObservation?.deathEvidence ?? null
  return deathEvidenceProvesRelayedRootExit(deathEvidence, placement.fence)
}

/** True when the current lease's owner is a shared server that outlives any single chat. */
export function isSharedAgentSessionOwner(record: {
  lease: { runtimeFence: number; ownerProcess: AgentSessionProcessIdentity | null }
  lastRunPlacement?: unknown
}): boolean {
  if (record.lease.ownerProcess?.shared === true) {
    return true
  }
  const placement = agentSessionRunPlacement(record)
  return (
    placement?.kind === 'relayed' &&
    placement.fence === record.lease.runtimeFence &&
    Boolean(placement.workload)
  )
}

/**
 * A pooled run whose close proved its part ended (its turns and commands under `workload`): read
 * as a run that ended with its app from here, so a later open never reattaches it to the shared
 * agent other chats keep alive. Any other placement is left as it is.
 */
export function withEndedPooledRunPart<R extends { lastRunPlacement?: unknown }>(
  record: R,
  workload: string
): R {
  const placement = agentSessionRunPlacement(record)
  return placement?.kind === 'relayed' && placement.workload === workload
    ? { ...record, lastRunPlacement: { kind: 'direct', fence: placement.fence } }
    : record
}
