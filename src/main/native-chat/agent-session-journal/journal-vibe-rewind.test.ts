import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  JOURNAL_DOMAIN_ITEM_COLUMNS,
  journalDomainItemColumns
} from './items/journal-domain-item-read-columns'
import { previewJournalDatabase, insertPreviewRow } from './items/journal-preview-rows.test-support'
import { JournalSqlScope } from './chat-reads/journal-sql-scope'
import { planJournalDomainRewindCut } from './rewind/journal-domain-rewind-cut'
import { removeJournalDomainRewindSuffix } from './rewind/journal-domain-rewind-removal'

import { readJournalDomainAcpHistory } from './provider-history/journal-domain-acp-history'
import { JournalForkPreparation } from './forks/journal-fork-preparation'
import { readJournalDomainForkBoundary } from './forks/journal-domain-fork-reads'
import { structuredAgentSessionForkBoundary } from '../agent-session-wire/acquisition/structured-agent-session-fork-boundary'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { encodeAgentSessionRecord } from '../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { JournalReplacementItem } from './context-epochs/journal-epoch-replacement'

function insertIndexedRow(
  db: ReturnType<typeof previewJournalDatabase>,
  row: AgentJournalRenderItem
) {
  insertPreviewRow(db, row)
  const columns = journalDomainItemColumns(row, JSON.stringify(row))
  db.prepare(
    `UPDATE journal_items SET placement_json=?,${JOURNAL_DOMAIN_ITEM_COLUMNS.map((column) => `${column}=?`).join(',')} WHERE session_id='chat' AND epoch='epoch' AND item_id=?`
  ).run(JSON.stringify({ ...row, body: undefined }), ...columns.values, row.itemId)
}

it.each(['chat', 'native'])(
  'removes the selected Vibe turn from %s history while preserving prior turns',
  (identitySessionId) => {
    const db = previewJournalDatabase()
    const key = (recordId: string) =>
      agentJournalItemKey({
        provider: 'legacy',
        agent: 'mistral-vibe',
        sessionId: identitySessionId,
        recordId
      })
    try {
      const rows: AgentJournalRenderItem[] = []
      for (const n of [1, 2]) {
        const turnId = `p:native:prompt%3A${n}`
        const turnItemId = key(`turn-lifecycle:${turnId}`)
        const userItemId = key(`item:p:native:input${n}`)
        rows.push({
          itemId: turnItemId,
          revision: 1,
          sequence: rows.length + 1,
          observedAt: 1,
          turnScope: { kind: 'turn', turnItemId },
          body: { kind: 'turn', turnId, state: 'completed', userItemId }
        })
        rows.push({
          itemId: userItemId,
          revision: 1,
          sequence: rows.length + 1,
          observedAt: 1,
          turnScope: { kind: 'turn', turnItemId },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `Question ${n}` }] }
        })
        rows.push({
          itemId: key(`item:p:native:reply${n}`),
          revision: 1,
          sequence: rows.length + 1,
          observedAt: 1,
          turnScope: { kind: 'turn', turnItemId },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: `Answer ${n}` }]
          }
        })
      }
      for (const row of rows) {
        insertIndexedRow(db, row)
      }
      const scope = new JournalSqlScope(db, 'chat', 'epoch')
      const selected = { itemId: rows[4].itemId, provider: 'mistral-vibe', nativeId: 'native' }
      expect(planJournalDomainRewindCut(scope, { ...selected, nativeId: 'other' })).toBeNull()
      const plan = planJournalDomainRewindCut(scope, selected)!
      expect(plan.cut).toEqual({
        floor: 0,
        providerItemId: rows[4].itemId,
        beforeTurnId: 'p:native:prompt%3A2',
        keptTurnId: null
      })
      db.exec('BEGIN')
      removeJournalDomainRewindSuffix(scope, plan.membership, 0, 7, 0, undefined)
      db.exec('COMMIT')
      expect(
        db
          .prepare('SELECT item_id FROM journal_items ORDER BY sequence')
          .all()
          .map((row) => row.item_id)
      ).toEqual(rows.slice(0, 3).map((row) => row.itemId))
    } finally {
      db.close()
    }
  }
)

it('writes the verified child checkpoint into the forked journal and cuts the inherited turn', () => {
  const source = previewJournalDatabase()
  const child = previewJournalDatabase()
  try {
    const record = agentSessionRecordFixture({
      sessionId: 'source-chat',
      provider: 'mistral-vibe',
      accountHome: { variable: 'VIBE_HOME', path: '/test/vibe' },
      providerHandleChain: [
        {
          linkId: 'link',
          origin: 'created',
          observedAt: 1,
          mintedAtFence: 1,
          handle: { transport: 'acp', agent: 'mistral-vibe', nativeId: 'original' }
        }
      ]
    })
    source
      .prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES(?,?)')
      .run(record.sessionId, JSON.stringify(encodeAgentSessionRecord(record)))
    const key = (n: number, kind: string) =>
      agentJournalItemKey({
        provider: 'legacy',
        agent: 'mistral-vibe',
        sessionId: 'chat',
        recordId: `${kind}:${n}`
      })
    for (const n of [1, 2, 3]) {
      const turnItemId = key(n, 'turn'),
        userItemId = key(n, 'user')
      const base = { observedAt: n, revision: 1, turnScope: { kind: 'turn' as const, turnItemId } }
      insertIndexedRow(source, {
        ...base,
        itemId: turnItemId,
        sequence: n * 3,
        body: { kind: 'turn', turnId: `p:original:prompt${n}`, state: 'completed', userItemId }
      })
      insertIndexedRow(source, {
        ...base,
        itemId: userItemId,
        sequence: n * 3 + 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `question${n}` }] }
      })
      insertIndexedRow(source, {
        ...base,
        itemId: key(n, 'reply'),
        sequence: n * 3 + 2,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `answer${n}` }] }
      })
    }
    source.exec(
      "UPDATE journal_items SET session_id='source-chat' WHERE session_id='chat'; UPDATE journal_chat_state SET session_id='source-chat' WHERE session_id='chat'"
    )
    const throughItemId = key(2, 'reply')
    const snapshot = readJournalDomainForkBoundary(
      new JournalSqlScope(source, record.sessionId, 'epoch'),
      throughItemId,
      undefined,
      false
    ).snapshot
    const retained = structuredAgentSessionForkBoundary(snapshot, record, throughItemId)!.retained
    const fork = new JournalForkPreparation(source, {
      source: {
        sessionId: record.sessionId,
        throughItemId,
        retained,
        capability: 'checkpoint',
        location: record.location,
        submissionsToken: null
      },
      vibeMapping: {
        source: 'original',
        target: 'copy',
        entries: {},
        turns: { prompt1: ['imported-0', 'imported-0'], prompt2: ['imported-2', 'imported-3'] }
      }
    })
    const items: JournalReplacementItem[] = []
    for (;;) {
      const step = fork.next()
      if (step.kind === 'complete') {
        break
      }
      if (step.kind === 'page') {
        items.push(...step.items)
      }
    }
    expect(items).toHaveLength(6)
    items.forEach((row, index) =>
      insertIndexedRow(child, {
        ...row,
        itemId: agentJournalItemKey(row.identity),
        revision: 1,
        observedAt: row.observedAt ?? 0,
        sequence: index + 1
      })
    )
    child.exec(
      "UPDATE journal_items SET session_id='child-chat' WHERE session_id='chat'; UPDATE journal_chat_state SET session_id='child-chat' WHERE session_id='chat'"
    )
    const scope = new JournalSqlScope(child, 'child-chat', 'epoch')
    const historyFacts = () =>
      readJournalDomainAcpHistory(scope, {
        kind: 'acp-history',
        sessionId: 'child-chat',
        agent: 'mistral-vibe',
        providerSessionId: 'copy',
        after: null
      })
    expect(historyFacts().adopted).toBe(true)
    const childRecord = {
      ...record,
      sessionId: 'child-chat',
      lease: { ...record.lease, sessionId: 'child-chat' },
      providerHandleChain: record.providerHandleChain.map((link) => ({
        ...link,
        handle: { ...link.handle, nativeId: 'copy' }
      })),
      forkedFrom: {
        sessionId: record.sessionId,
        itemId: throughItemId,
        childBoundary: {
          kind: 'item' as const,
          itemId: agentJournalItemKey(items.at(-1)!.identity)
        }
      }
    }
    child
      .prepare('INSERT INTO agent_session_records(session_id, record_json) VALUES(?,?)')
      .run('child-chat', JSON.stringify(encodeAgentSessionRecord(childRecord)))
    expect(historyFacts()).toMatchObject({
      adopted: false,
      copiedVibeTurns: [
        'p:copy:%5B%22imported-0%22%2C%22imported-0%22%5D',
        'p:copy:%5B%22imported-2%22%2C%22imported-3%22%5D'
      ]
    })
    const selected = {
      itemId: agentJournalItemKey(items[4]!.identity),
      provider: 'mistral-vibe',
      nativeId: 'copy'
    }
    expect(planJournalDomainRewindCut(scope, { ...selected, nativeId: 'original' })).toBeNull()
    const cut = planJournalDomainRewindCut(scope, selected)!
    expect(cut.cut).toMatchObject({
      beforeTurnId: 'p:copy:%5B%22imported-2%22%2C%22imported-3%22%5D'
    })
    child.exec('BEGIN')
    removeJournalDomainRewindSuffix(scope, cut.membership, 0, 7, 0, undefined)
    child.exec('COMMIT')
    expect(child.prepare('SELECT COUNT(*) AS n FROM journal_items').get()!.n).toBe(3)
  } finally {
    source.close()
    child.close()
  }
})
