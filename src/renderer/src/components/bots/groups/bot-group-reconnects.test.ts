import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { projectBotGroupTranscript } from './bot-group-reconnects'

const payload = { head: '{}', byteLength: 2, digest: '', truncated: false }
const fallback: AgentJournalStatusItem = {
  kind: 'status',
  tone: 'warning',
  text: 'Falling back from WebSockets to HTTPS transport. request timed out',
  providerFrame: { provider: 'codex', kind: 'notification:warning', payload }
}

function retry(attempt: number): AgentJournalStatusItem {
  const failure = agentSessionFailureFact('providerRetrying', {
    detail: { audience: 'person', text: `Reconnecting... ${attempt}/5` },
    retry: { cause: 'request timed out' }
  })
  return {
    kind: 'status',
    tone: 'warning',
    liveRetryShown: true,
    ...agentSessionFailureWords(failure, { surface: 'row', agentName: 'Codex' }),
    providerFrame: { provider: 'codex', kind: 'notification:error', payload }
  }
}

function journal(bodies: AgentJournalRenderItem['body'][]): AgentJournalRenderItem[] {
  return bodies.map((body, index) => ({
    body,
    itemId: String(index),
    revision: 1,
    observedAt: index,
    sequence: index + 1,
    turnScope: { kind: 'turn', turnItemId: 'first' }
  }))
}

it('preserves each retry diagnostic under the first key without concealing the terminal error', () => {
  const cycle = [retry(2), retry(3), retry(4), retry(5), fallback]
  const items = journal([
    ...cycle,
    ...cycle,
    ...cycle,
    { kind: 'status', tone: 'error', text: 'request timed out' }
  ])
  const live = projectBotGroupTranscript(items.slice(0, 3), 'codex')
  expect(live.messages.map((row) => row.id)).toEqual(['0'])
  expect(live.reconnects?.get('0')).toMatchObject({ active: true, progress: '4/5', https: false })
  const saved = projectBotGroupTranscript(items, 'codex')
  expect(saved.messages.map((row) => row.id)).toEqual(['0', '15'])
  const run = saved.reconnects?.get('0')
  expect(run).toMatchObject({ active: false, https: true })
  expect(run?.rows.map((row) => row.id)).toEqual([
    '0',
    '1',
    '2',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10',
    '11',
    '12',
    '13',
    '14'
  ])
})

it('keeps lookalikes separate and never attributes a fallback to another run, agent or turn', () => {
  const items = journal([
    fallback,
    retry(2),
    retry(3),
    fallback,
    retry(2),
    fallback,
    retry(2),
    fallback,
    { ...fallback, text: 'A separate warning' },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: fallback.text }] },
    retry(2),
    fallback
  ])
  items[3]!.agentId = 'child'
  items[5]!.attempt = 2
  items[7]!.turnScope = { kind: 'turn', turnItemId: 'second' }
  const result = projectBotGroupTranscript(items, 'codex')
  expect(result.messages.map((row) => row.id)).toEqual([
    '0',
    '1',
    '3',
    '4',
    '5',
    '6',
    '7',
    '8',
    '9',
    '10'
  ])
  expect(result.reconnects?.get('1')?.rows.map((row) => row.id)).toEqual(['1', '2'])
  expect(result.reconnects?.get('10')?.rows.map((row) => row.id)).toEqual(['10', '11'])
})
