import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionRewindTargetIds } from '../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-targets'
import { applyJournalDomainSubmission } from './journal-domain-submission-admission'
import { applyJournalDomainDispatch } from './dispatch/journal-domain-dispatch'
import { journalDomainSubmission } from './status/journal-domain-status-inputs'
import { planJournalDomainRewindCut } from './rewind/journal-domain-rewind-cut'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { openStopJournal, target } from './stops/journal-stop-writer.test-fixture'

it('cuts a thread-scoped send at its stable row when the lifecycle names the accepted echo', () => {
  const { db, sink, items, close } = openStopJournal()
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const vibe = { sessionId: target.sessionId, nativeId: 'native' }
  const echo = {
    provider: 'legacy',
    agent: 'mistral-vibe',
    sessionId: 'native',
    recordId: 'item:echo'
  } as const
  try {
    db.exec('BEGIN')
    applyJournalDomainSubmission(
      db,
      tmpdir(),
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: 'send',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Question' }] },
          fence: 1,
          payloadFingerprint: 'question',
          origin: 'client'
        }
      },
      {
        identity: {
          sessionId: target.sessionId,
          workspaceId: 'workspace',
          hostId: 'local',
          agent: 'mistral-vibe',
          providerHandle: null
        }
      },
      1
    )
    applyJournalDomainDispatch(
      db,
      target,
      {
        kind: 'dispatch',
        input: { clientMessageId: 'send', fence: 1, state: 'accepted', providerIdentity: echo }
      },
      2
    )
    db.exec('COMMIT')
    const lifecycle = (turnId: string) =>
      sink.appendItem(
        { ...echo, recordId: 'turn-lifecycle:turn' },
        { kind: 'turn', state: 'completed', turnId, userItemId: agentJournalItemKey(echo) },
        { turnScope: { kind: 'thread' } }
      )
    const submissions = [journalDomainSubmission(scope, 'send')!]
    const rows = () => agentSessionRewindTargetIds({ items: items(), submissions }, 0, false, vibe)
    const cut = () =>
      planJournalDomainRewindCut(scope, {
        itemId: 'orca:send',
        provider: 'mistral-vibe',
        nativeId: 'native'
      })
    lifecycle('p:native:prompt%3Asend')
    expect([...rows()]).toEqual(['orca:send'])
    const user = items().find((row) => row.itemId === 'orca:send')!
    expect(cut()).toMatchObject({
      cut: { beforeTurnId: 'p:native:prompt%3Asend' },
      membership: { boundary: { sequence: user.sequence } }
    })
    lifecycle('p:another:prompt%3Asend')
    expect([...rows()]).toEqual([])
    expect(cut()).toBeNull()
  } finally {
    close()
  }
})
