import {
  agentSessionRunPlacement,
  type AgentSessionRunPlacement
} from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  chatListsNoOtherWriter,
  speaksForDaemonStart,
  type ProviderRelayProvenEnd
} from './provider-relay-ended-agent-proof'
import { KeptProviderRelayUnreachableError } from './provider-relay-kept-rebind'
import type { ProviderRelayRunRecord } from './provider-relay-run-liveness'

type Records = {
  get: (sessionId: string) => AgentSessionRecord | null
  list: () => readonly AgentSessionRecord[]
  /** Records that the chat's pooled run under `workload` was proven over. */
  endPooledRunPart?: (sessionId: string, workload: string) => Promise<unknown>
  /** Records, with the chat's run `relayId`, that a start beside it was admitted on proof. */
  markRestartByProof?: (sessionId: string, relayId: string) => Promise<unknown>
}

/** The session host's records, read by agents shared between chats (which chats a kept one serves). */
let records: Records | null = null

export function installProviderRelayRecords(installed: Records | null): void {
  records = installed
}

export function providerRelayRecordsInstalled(): boolean {
  return records !== null
}

export type ProviderRelayPlacedRun = {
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

/** A chat's close proved its part of a shared agent ended: its next open, even in a later app,
 *  starts a new run instead of reattaching to the agent other chats keep. */
export function endProviderRelayPooledRunPart(sessionId: string, workload: string): Promise<void> {
  return Promise.resolve(records?.endPooledRunPart?.(sessionId, workload)).then(
    () => {},
    () => {}
  )
}

/** How long a start admitted on proof waits for its daemon's listing just before it spawns. */
const DISPATCH_LISTING_WAIT_MS = 3_000

function restartByProofMarked(sessionId: string, ended: ProviderRelayProvenEnd): boolean {
  const placement = providerRelayPlacedRunOf(sessionId)?.placement
  return placement?.relayId === ended.relayId && placement.restartByProof === true
}

/**
 * The chat's record says, with the run a start was admitted beside on proof, that such a start
 * was made: a later ask, in a later app too, then still asks that daemon start what it lists for
 * the chat, even once that start reports the run over. False when the record doesn't carry the
 * mark afterwards (no host, a failed write, another run committed since).
 */
async function restartByProofRecorded(
  sessionId: string,
  ended: ProviderRelayProvenEnd
): Promise<boolean> {
  if (!restartByProofMarked(sessionId, ended)) {
    await Promise.resolve(records?.markRestartByProof?.(sessionId, ended.relayId)).catch(() => {})
  }
  return restartByProofMarked(sessionId, ended)
}

/**
 * An ask a proof admitted (`ended`) that starts nothing itself, before the start that follows it:
 * the record carries the admission to that start's own ask. Refused when the record can't.
 */
export async function markProvenRestart(
  sessionId: string,
  ended: ProviderRelayProvenEnd | null
): Promise<void> {
  if (ended && !(await restartByProofRecorded(sessionId, ended))) {
    throw new KeptProviderRelayUnreachableError(sessionId)
  }
}

/**
 * The last check of a start admitted on proof, made when everything but the spawn is ready. The
 * chat's record carries the mark (`restartByProofRecorded`), the client the spawn goes to still speaks
 * for the daemon start that gave the proof, and that start still lists nothing else for the chat
 * that can write. With no mark, no daemon, another start, or no answer, the start is not made, in
 * the app either.
 */
export async function provenRestartAdmitted(
  destination: DaemonClient | null,
  sessionId: string,
  ended: ProviderRelayProvenEnd
): Promise<boolean> {
  return (
    (await restartByProofRecorded(sessionId, ended)) &&
    destination !== null &&
    (await chatListsNoOtherWriter(destination, sessionId, ended, DISPATCH_LISTING_WAIT_MS)) ===
      true &&
    restartByProofMarked(sessionId, ended)
  )
}

/**
 * A start admitted on proof (`ended`) whose client no longer speaks for the daemon start that
 * gave the proof. Read with nothing awaited before the spawn is sent, and before a launch is
 * handed back to the app: off that start, neither happens.
 */
export function offProvenStart(
  client: DaemonClient | null,
  ended: ProviderRelayProvenEnd | null
): boolean {
  return ended !== null && !speaksForDaemonStart(client, ended.daemon)
}
