import type { AgentSessionRunPlacement } from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  chatListsNoOtherWriter,
  type ProviderRelayProvenEnd
} from './provider-relay-ended-agent-proof'
import { currentPlacement } from './provider-relay-run-liveness'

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

export type ProviderRelayPlacedRun = {
  record: AgentSessionRecord
  placement: Extract<AgentSessionRunPlacement, { kind: 'relayed' }>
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

/**
 * The last check of a start admitted on proof, made when everything but the spawn is ready. First
 * the chat's record says, with the run it was admitted beside, that such a start was made: a later
 * start, in a later app too, then still asks that daemon start what it lists for the chat. Then
 * the client the spawn goes to must still speak for the daemon start that gave the proof, and
 * that start must still list nothing else for the chat that can write. False when the record
 * doesn't carry the mark afterwards (no host, a failed write, another run committed since), with
 * no daemon, another start, or no answer: the start is not made, in the app either.
 */
export async function provenRestartAdmitted(
  destination: DaemonClient | null,
  sessionId: string,
  ended: ProviderRelayProvenEnd
): Promise<boolean> {
  const marked = (): boolean => {
    const placement = providerRelayPlacedRunOf(sessionId)?.placement
    return placement?.relayId === ended.relayId && placement.restartByProof === true
  }
  if (!marked()) {
    await Promise.resolve(records?.markRestartByProof?.(sessionId, ended.relayId)).catch(() => {})
  }
  return (
    marked() &&
    destination !== null &&
    chatListsNoOtherWriter(destination, sessionId, ended, DISPATCH_LISTING_WAIT_MS)
  )
}
