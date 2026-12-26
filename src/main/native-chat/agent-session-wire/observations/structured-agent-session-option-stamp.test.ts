import { describe, expect, it } from 'vitest'

import { structuredAgentSessionOptionStamp } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { noteStructuredAgentSessionRuntimeOptions } from '../options/structured-agent-session-ran-options'
import { structuredAgentSessionStatusSummary } from './structured-agent-session-status-summary'

const SESSION = '11111111-1111-4111-8111-111111111111'

function stampFor(reported: string, saved: string): string {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION }))
  const record = agentSessionConversationView({ ...base, options: { model: saved } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the summary reads only the child's phase and report
  const child = { phase: 'ready', fence: 1, generation: 1 } as never
  noteStructuredAgentSessionRuntimeOptions(child, { model: reported }, true)
  const summary = structuredAgentSessionStatusSummary({
    sessionId: SESSION,
    session: { params: { location: base.location, provider: 'claude' }, child },
    lastActivityAt: 5,
    record,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; only the projected status and prompt matter
    state: { summary: { status: 'idle', latestPrompt: 'hi' } } as never,
    stopping: false,
    childWork: {},
    namingFailure: undefined,
    now: () => 5
  })
  return structuredAgentSessionOptionStamp(summary)
}

describe('structured option stamp', () => {
  it('moves when another device saves a model while the child still reports the old one', () => {
    expect(stampFor('claude-opus-4', 'claude-sonnet-4')).not.toBe(
      stampFor('claude-opus-4', 'claude-haiku-4')
    )
  })
})
