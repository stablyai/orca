// Attribute proven owner deaths through every store transaction using recorded runtime endings.
// Unknown/older-build/terminal owners retain generic guidance instead of an invented cause.

import { randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRunPlacement } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionStoreState } from './agent-session-store-state'

let incarnation = randomUUID()

export type AgentSessionRuntimeFacts = {
  incarnation: string
  ends: AgentSessionStoreState['runtimeEnds']
}

export function agentSessionRuntimeIncarnation(): string {
  return incarnation
}

export function attributeAgentSessionRuntimeRecord(
  before: AgentSessionRecord | undefined,
  after: AgentSessionRecord,
  runtimeEnds: AgentSessionStoreState['runtimeEnds'],
  runtime: string = incarnation
): AgentSessionRecord {
  const { ownerProcess, deathEvidence } = after.lease
  const placement = agentSessionRunPlacement(after)
  if (ownerProcess && !ownerProcess.runtime && ownerProcess !== before?.lease.ownerProcess) {
    const nextPlacement =
      placement?.kind === 'relayed' &&
      placement.fence === after.lease.runtimeFence &&
      !placement.agent.runtime
        ? { ...placement, agent: { ...placement.agent, runtime } }
        : undefined
    return {
      ...after,
      ...(nextPlacement ? { lastRunPlacement: nextPlacement } : {}),
      lease: { ...after.lease, ownerProcess: { ...ownerProcess, runtime } }
    }
  }
  const heldBy = before?.lease.ownerProcess?.runtime
  if (
    !deathEvidence ||
    deathEvidence === before?.lease.deathEvidence ||
    deathEvidence.runtimeEnd !== undefined ||
    !heldBy ||
    heldBy === runtime ||
    // Terminal-owned agents never depended on Orca's pipes.
    before?.lease.claimStatus === 'conflicted' ||
    !runtimeEnds
  ) {
    return after
  }
  // Only a recorded start without an end proves a crash; missing/pruned/unreadable records remain unknown.
  const runtimeEnd = runtimeEnds.get(heldBy)
  if (!runtimeEnd) {
    return after
  }
  return { ...after, lease: { ...after.lease, deathEvidence: { ...deathEvidence, runtimeEnd } } }
}

export function attributeAgentSessionRuntime(
  published: AgentSessionStoreState,
  draft: AgentSessionStoreState
): void {
  for (const [sessionId, record] of draft.records) {
    const before = published.records.get(sessionId)
    if (record !== before) {
      const next = attributeAgentSessionRuntimeRecord(before, record, draft.runtimeEnds)
      if (next !== record) {
        draft.records.set(sessionId, next)
      }
    }
  }
}
