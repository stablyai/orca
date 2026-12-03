import {
  agentSessionRunPlacement,
  type AgentSessionRunPlacement
} from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { currentPlacement } from './provider-relay-run-liveness'

type Records = {
  get: (sessionId: string) => AgentSessionRecord | null
  list: () => readonly AgentSessionRecord[]
  /** Records that the chat's pooled run under `workload` was proven over. */
  endPooledRunPart?: (sessionId: string, workload: string) => Promise<unknown>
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

/** Whether a retained relay has recorded work outside the parts already being stopped. */
export function providerRelayHasOtherRunParts(
  relayId: string,
  stopping: (sessionId: string, workload: string) => boolean
): boolean {
  return (
    !records ||
    records.list().some((record) => {
      const placement = agentSessionRunPlacement(record)
      return (
        placement?.kind === 'relayed' &&
        placement.relayId === relayId &&
        (!placement.workload || !stopping(record.sessionId, placement.workload))
      )
    })
  )
}

/** A chat's close proved its part of a shared agent ended: its next open, even in a later app,
 *  starts a new run instead of reattaching to the agent other chats keep. */
export function endProviderRelayPooledRunPart(sessionId: string, workload: string): Promise<void> {
  return Promise.resolve(records?.endPooledRunPart?.(sessionId, workload)).then(
    () => {},
    () => {}
  )
}
