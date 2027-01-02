import {
  agentSessionRunPlacement,
  type AgentSessionRunPlacement
} from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ProviderRelayRunRecord } from './provider-relay-run-liveness'

type Records = {
  get: (sessionId: string) => AgentSessionRecord | null
  list: () => readonly AgentSessionRecord[]
  /** Records that the chat's pooled run under `workload` was proven over. */
  endPooledRunPart?: (sessionId: string, workload: string) => Promise<unknown>
  noteRunIdleStopped?: (sessionId: string, instance: string, relayId: string) => Promise<unknown>
  /** Some unreadable chats may have run on a relay this Orca can't name. */
  holdsUnreadablePlacement?: () => boolean
}

/** The session host's records, read by agents shared between chats (which chats a kept one serves). */
let records: Records | null = null

export function installProviderRelayRecords(installed: Records | null): void {
  records = installed
}

export function providerRelayRecordsInstalled(): boolean {
  return records !== null
}

type ProviderRelayPlacedRun = {
  record: AgentSessionRecord
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
}

/**
 * The placement of the run the record's owner belongs to. A recorded owner that isn't the
 * placement's agent means a build that records no placement started a later run: the placement is
 * stale and names nothing.
 */
export function currentPlacement(record: ProviderRelayRunRecord): AgentSessionRunPlacement | null {
  const placement = agentSessionRunPlacement(record)
  const owner = record.lease?.ownerProcess ?? record.ownerObservation?.ownerProcess ?? null
  if (
    placement?.kind === 'relayed' &&
    owner &&
    (owner.pid !== placement.agent.pid || owner.spawnToken !== placement.agent.spawnToken)
  ) {
    return null
  }
  return placement
}

/** Names the current placement's run; its runtime is recovery state that settling the run clears. */
export function currentPlacementKey(record: ProviderRelayRunRecord): string {
  return JSON.stringify(currentPlacement(record), (key, value: unknown) =>
    key === 'runtime' || key === 'idleStopped' ? undefined : value
  )
}

export type ProviderRelayPlacementLogFields = {
  readonly relayId?: string
  readonly daemonInstance?: string
  readonly daemonPid?: number
}

/** Log-safe relay and daemon identity from the record's current placement; omits tokens and paths. */
export function providerRelayPlacementLogFields(
  record: ProviderRelayRunRecord | null | undefined
): ProviderRelayPlacementLogFields {
  const placement = record ? currentPlacement(record) : null
  return placement?.kind === 'relayed'
    ? {
        relayId: placement.relayId,
        daemonInstance: placement.daemon.instance,
        daemonPid: placement.daemon.pid
      }
    : {}
}

/**
 * The chat's last run, when it ran under a daemon and its recorded owner is still that run's agent
 * (a build that records no placement may have started a later run).
 */
export function providerRelayPlacedRun(record: AgentSessionRecord): ProviderRelayPlacedRun | null {
  const placement = currentPlacement(record)
  return placement?.kind === 'relayed' ? { record, placement } : null
}

export function providerRelayPlacedRunOf(sessionId: string): ProviderRelayPlacedRun | null {
  const record = records?.get(sessionId) ?? null
  return record ? providerRelayPlacedRun(record) : null
}

/** True once every chat that ran on this relay has saved that it finished; only then may it go. */
export async function saveProviderRelayIdleStopped(
  instance: string,
  relayId: string
): Promise<boolean> {
  const unsaved = (): string[] | undefined =>
    records?.list().flatMap((record) => {
      const run = agentSessionRunPlacement(record)
      return run?.kind === 'relayed' &&
        run.relayId === relayId &&
        run.daemon.instance === instance &&
        !run.idleStopped
        ? [record.sessionId]
        : []
    })
  const note = records?.noteRunIdleStopped
  try {
    for (const sessionId of (note && unsaved()) ?? []) {
      await note!(sessionId, instance, relayId)
    }
    return (
      note !== undefined &&
      unsaved()?.length === 0 &&
      records?.holdsUnreadablePlacement?.() === false
    )
  } catch {
    return false
  }
}

/** A chat's close proved its part of a shared agent ended: its next open, even in a later app,
 *  starts a new run instead of reattaching to the agent other chats keep. */
export function endProviderRelayPooledRunPart(sessionId: string, workload: string): Promise<void> {
  return Promise.resolve(records?.endPooledRunPart?.(sessionId, workload)).then(
    () => {},
    () => {}
  )
}
