import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  automaticSwitchMovedToSentence,
  automaticSwitchNoteClientMessageId
} from '../../../../../../shared/agent-session/journal/automatic-switch-note'
import { selectStructuredAgentSettledTurns } from '../../../../../../shared/agent-session/view/structured-agent-session-turn-timing'
import { switchingAccountsSummary } from '../../session/status/structured-agent-session-status-projection'

const NOW = 1_800_000_000_000

it('shows a held chat as working on the switch while its failure stays the host status', () => {
  const failed = {
    sessionId: 's',
    workspaceId: 'w',
    agent: 'claude',
    status: 'idle',
    turnOutcome: 'failure',
    toolInput: 'ls',
    latestPrompt: 'fix it',
    updatedAt: NOW
  } as AgentSessionStatusSummary
  expect(switchingAccountsSummary(failed)).toBe(failed)
  const held = { ...failed, usageLimitSwitchHold: { turnItemId: 'orca:t1' } }
  const shown = switchingAccountsSummary(held)
  expect(shown).toMatchObject({ status: 'working', toolName: 'Switching accounts…' })
  expect(shown?.turnOutcome).toBeUndefined()
  expect(shown?.toolInput).toBeUndefined()
  expect(held.turnOutcome).toBe('failure')
})

it('drops the Failed bar of a turn another account continued, and only once something followed it', () => {
  let sequence = 0
  const row = (clientMessageId: string, body: AgentJournalItemBody): AgentJournalRenderItem => ({
    itemId: agentJournalItemKey({ provider: 'orca', clientMessageId }),
    revision: 1,
    sequence: ++sequence,
    observedAt: NOW,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    body
  })
  const turn = (name: string, outcome: 'failure' | 'success') => [
    row(`${name}-ask`, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: name }] }),
    row(name, {
      kind: 'turn',
      turnId: name,
      providerTurnId: name,
      state: 'completed',
      outcome,
      startedAt: NOW,
      completedAt: NOW + 60_000,
      userItemId: agentJournalItemKey({ provider: 'orca', clientMessageId: `${name}-ask` })
    })
  ]
  const moved = row(
    automaticSwitchNoteClientMessageId(
      agentJournalItemKey({ provider: 'orca', clientMessageId: 'limited' })
    ),
    {
      kind: 'status',
      text: automaticSwitchMovedToSentence('next@example.test')
    } as AgentJournalItemBody
  )
  const ask = agentJournalItemKey({ provider: 'orca', clientMessageId: 'limited-ask' })
  const waiting = [...turn('limited', 'failure'), moved]
  expect(selectStructuredAgentSettledTurns(waiting).get(ask)?.verdict).toBe('failure')
  const continued = [...waiting, ...turn('continued', 'success')]
  expect(selectStructuredAgentSettledTurns(continued).get(ask)).toBeNull()
})
