import { expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { planJournalDomainRewindCut } from './journal-domain-rewind-cut'
import { JournalSqlScope } from './journal-sql-scope'
import { messageFixture, target } from './journal-sql-message.test-fixture'

const FILE = '/host/account/sessions/source.jsonl'
const prompt = (...texts: string[]): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: texts.map((text) => ({ type: 'text' as const, text }))
})
const answer = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

it('names the prompts a Pi rewind removes, so Pi can check its branch ends with them', () => {
  const f = messageFixture()
  const rows: [string, AgentJournalItemBody][] = [
    ['pi:entry-1', prompt('from the terminal')],
    ['pi:entry-2', answer('terminal answer')],
    [agentJournalSubmissionKey('second'), prompt('second')],
    ['pi:entry-4', answer('second answer')],
    // Pi stores no prompt for a command, so the proof skips it.
    [agentJournalSubmissionKey('compact'), { ...prompt('/compact'), command: { name: 'compact' } }],
    [agentJournalSubmissionKey('third'), prompt('third', 'two lines')]
  ]
  rows.forEach(([itemId, body], index) =>
    f.seedItem({
      itemId,
      revision: 0,
      sequence: index + 1,
      observedAt: index + 1,
      body,
      turnScope: { kind: 'thread' }
    })
  )
  const cutAt = (clientMessageId: string) =>
    planJournalDomainRewindCut(new JournalSqlScope(f.db, target.sessionId, target.epoch), {
      itemId: agentJournalSubmissionKey(clientMessageId),
      provider: 'pi',
      nativeId: FILE
    })?.cut ?? null

  expect(cutAt('second')).toEqual({
    floor: 0,
    providerItemId: agentJournalSubmissionKey('second'),
    beforeMessage: { sessionId: FILE, prompts: ['second', 'third\ntwo lines'] }
  })
  expect(cutAt('compact')).toBeNull()
})
