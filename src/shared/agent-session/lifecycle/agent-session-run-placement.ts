import {
  isAgentSessionProcessIdentity,
  type AgentSessionProcessIdentity
} from './agent-session-record'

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
      relayId: string
      daemon: AgentSessionRunDaemon
      /** The run's agent process, kept here because owner release clears the lease's copy. */
      agent: AgentSessionProcessIdentity
      /** A pooled run's own commands on its shared agent (its lease id), so a later app cleans them. */
      workload?: string
      /**
       * A start beside this run was admitted on proof that its agent's process group was gone,
       * while its daemon start could not say so. That start's agent may be registered under the
       * same daemon start with no run committed, so until the next run's commit replaces this
       * placement, a start first asks that daemon start what it lists for the chat.
       */
      restartByProof?: true
    }

/** What a launch knows before the process commit adds the fence and the agent's identity. */
export type AgentSessionRunPlacementLaunch =
  | { kind: 'direct' }
  | {
      kind: 'relayed'
      relayId: string
      daemon: AgentSessionRunDaemon
      workload?: string
      /** A shared agent's start time: its chat's owner identity has none (recovery never signals
       *  a server other chats share), but its run's exit proof needs one. */
      agentStartTimeMs?: number
    }

const positiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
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
    positiveInt(daemon.pid) &&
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
        relayId: placement.relayId,
        daemon: placement.daemon,
        agent: placement.agent,
        ...(shortString(placement.workload) ? { workload: placement.workload } : {}),
        ...(placement.restartByProof === true ? { restartByProof: true } : {})
      }
    : null
}

/**
 * Marks the record's relayed run `relayId` as one a start was admitted beside on proof. Any other
 * placement (a later run committed since, or none) is left as it is.
 */
export function withRestartByProof<R extends { lastRunPlacement?: unknown }>(
  record: R,
  relayId: string
): R {
  const placement = agentSessionRunPlacement(record)
  return placement?.kind === 'relayed' &&
    placement.relayId === relayId &&
    placement.restartByProof !== true
    ? { ...record, lastRunPlacement: { ...placement, restartByProof: true } }
    : record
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
