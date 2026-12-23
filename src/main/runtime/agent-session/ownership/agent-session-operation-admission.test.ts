import { describe, expect, it } from 'vitest'
import type { AgentSessionOperationRow } from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import {
  admitAgentSessionOperationInto,
  insertAcceptedAgentSessionOperationInto
} from './agent-session-operation-admission'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const HOST_NOW = 1_800_000_000_000
const ENTROPY = '0123456789abcdef0123456789abcdef'

function decisionsOverTime(clientAheadMs: number, hostTimes: readonly number[]): string[] {
  const state = { operations: new Map<string, AgentSessionOperationRow>() }
  const operationId = `${HOST_NOW + clientAheadMs}-${ENTROPY}`
  return hostTimes.map((now) => {
    const decision = admitAgentSessionOperationInto(state, {
      callerKey: 'phone',
      operationId,
      fingerprint: 'launch',
      now
    })
    return decision.decision === 'refused' ? decision.code : decision.decision
  })
}

describe('operation ids from a client whose clock is ahead of the host', () => {
  it('admits one once, never again after its row is pruned, and keeps on-time rows a day', () => {
    // 3 days ahead: the row outlives the id's own timestamp plus the max age.
    expect(
      decisionsOverTime(3 * DAY, [
        HOST_NOW,
        HOST_NOW + DAY + 6 * MINUTE,
        HOST_NOW + 4 * DAY,
        HOST_NOW + 4 * DAY + 6 * MINUTE,
        HOST_NOW + 30 * DAY
      ])
    ).toEqual([
      'admit',
      'replay',
      'replay',
      'agent_session_operation_expired',
      'agent_session_operation_expired'
    ])
    expect(
      decisionsOverTime(0, [HOST_NOW, HOST_NOW + DAY + 4 * MINUTE, HOST_NOW + DAY + 6 * MINUTE])
    ).toEqual(['admit', 'replay', 'agent_session_operation_expired'])
    expect(decisionsOverTime(7 * DAY + MINUTE, [HOST_NOW])).toEqual([
      'agent_session_operation_invalid'
    ])
  })

  it('keeps an id accepted by receipt out of admission, without letting a far one pin its row', () => {
    const state = { operations: new Map<string, AgentSessionOperationRow>() }
    const accept = (operationId: string): void =>
      insertAcceptedAgentSessionOperationInto(state, {
        callerKey: 'phone',
        operationId,
        fingerprint: 'send',
        now: HOST_NOW,
        outcome: { status: 'succeeded', sessionId: 'session' }
      })
    const sent = `${HOST_NOW + 3 * DAY}-${ENTROPY}`
    const farAhead = `${HOST_NOW + 365 * DAY}-${ENTROPY}`
    accept(sent)
    accept(farAhead)
    const admit = (now: number): string => {
      const decision = admitAgentSessionOperationInto(state, {
        callerKey: 'phone',
        operationId: sent,
        fingerprint: 'send',
        now
      })
      return decision.decision === 'refused' ? decision.code : decision.decision
    }
    expect([admit(HOST_NOW + DAY + 6 * MINUTE), admit(HOST_NOW + 4 * DAY + 6 * MINUTE)]).toEqual([
      'replay',
      'agent_session_operation_expired'
    ])
    expect(
      [...state.operations.values()].find((row) => row.operationId === farAhead)?.expiresAt
    ).toBe(HOST_NOW + 8 * DAY + 5 * MINUTE)
  })
})
