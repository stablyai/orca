import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { applyAgentSessionRecordCommand } from './agent-session-record-command'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands read and write only the account fields and updatedAt.
const base = { updatedAt: 1 } as AgentSessionRecord

const pick = (record: AgentSessionRecord, accountId: string | null, now: number) =>
  applyAgentSessionRecordCommand(record, {
    kind: 'claude-account',
    account: accountId ? { kind: 'managed', accountId } : null,
    now
  }).record

const settle = (record: AgentSessionRecord, observed: unknown) =>
  applyAgentSessionRecordCommand(record, {
    kind: 'claude-account-repick-settled',
    pick: observed as number
  }).record

it('settles only the account pick a retirement pass observed, even within one millisecond', () => {
  const first = pick(base, 'work', 10)
  const observed = first.claudeAccountRepick
  // A second pick in the same millisecond, before and after the first one settles.
  const second = pick(first, null, 10)
  expect(settle(second, observed).claudeAccountRepick).toBe(second.claudeAccountRepick)
  const settled = settle(first, observed)
  expect(settled.claudeAccountRepick).toBeUndefined()
  const third = pick(settled, 'home', 10)
  expect(settle(third, observed).claudeAccountRepick).toBe(third.claudeAccountRepick)
  expect(settle(third, third.claudeAccountRepick).claudeAccountRepick).toBeUndefined()
})
