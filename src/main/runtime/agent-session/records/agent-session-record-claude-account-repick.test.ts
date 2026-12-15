import { expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { applyAgentSessionRecordCommand } from './agent-session-record-command'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands read and write only the account fields and updatedAt.
const base = { updatedAt: 1 } as AgentSessionRecord

it('settles only the account pick a retirement pass observed, never a newer one', () => {
  const first = applyAgentSessionRecordCommand(base, {
    kind: 'claude-account',
    account: { kind: 'managed', accountId: 'work' },
    now: 10
  }).record
  const second = applyAgentSessionRecordCommand(first, {
    kind: 'claude-account',
    account: null,
    now: 20
  }).record
  expect(second.claudeAccountRepickAt).toBe(20)
  expect(second.claudeAccount).toBeUndefined()

  const stale = applyAgentSessionRecordCommand(second, {
    kind: 'claude-account-repick-settled',
    at: 10
  }).record
  expect(stale.claudeAccountRepickAt).toBe(20)

  const settled = applyAgentSessionRecordCommand(stale, {
    kind: 'claude-account-repick-settled',
    at: 20
  }).record
  expect(settled.claudeAccountRepickAt).toBeUndefined()
})
