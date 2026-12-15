import { serialize } from 'node:v8'
import { expect, it } from 'vitest'
import { readCodexHistoryJournalView } from '../../codex/history/journal-views/codex-history-journal-view'
import { readPiHistoryJournalView } from '../../pi/rpc/history/rpc-history-journal-view'
import { readJournalDomainClaudeIdentities } from './journal-sql-claude-identities'
import {
  PREVIEW_PREFIX,
  previewHistoryJournal,
  previewJournalDatabase,
  previewJournalReads
} from './journal-preview-rows.test-support'

it('keeps attach replies proportional to identities across 50,000 rows', async () => {
  const db = previewJournalDatabase()
  try {
    db.exec(`WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<50000)
 INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
 kind,message_role,root,producer_agent_id,producer_attempt,placement_json,payload_json,codex_thread_id,codex_turn_id)
 SELECT 'chat','epoch',key,n,1,n,0,1,'message','assistant',n%2,
 CASE WHEN n%2=0 THEN 'helper' END,1,placement,json_patch(json_object('itemId',key,'sequence',n,'revision',1,'observedAt',n,
 'body',json_object('kind','message','role','assistant','blocks',json_array(json_object('type','text','text',printf('%0256d',n))))),placement),
 'thread',CAST(n/100 AS TEXT) FROM (SELECT n,'codex:thread:'||(n/100)||':'||n AS key,
 CASE WHEN n%2=0 THEN '{"agentId":"helper","producerKind":"agent","providerParentRef":"helper"}' ELSE '{}' END AS placement FROM rows)`)
    let bytes = 0
    let calls = 0
    const reads = previewJournalReads(db, (reply) => {
      bytes += serialize(reply).byteLength
      calls++
    })
    const journal = previewHistoryJournal(reads)
    const signal = new AbortController().signal
    const start = performance.now()
    const codex = await readCodexHistoryJournalView(journal, 'thread', signal, false, true)
    const pi = await readPiHistoryJournalView(journal, new Set(['pi']))
    const { newest, turns } = await reads.claudeHistoryHead('claude', signal)
    const identities = readJournalDomainClaudeIdentities(db, PREVIEW_PREFIX)
    bytes += serialize(identities).byteLength
    const elapsed = performance.now() - start
    expect(calls).toBeLessThan(12)
    expect(codex.known.size).toBe(500)
    expect(pi.ownWorkSequence).toBe(0)
    expect(newest).toBeUndefined()
    expect(turns).toBe(0)
    expect(identities.parents).toHaveLength(1)
    expect(bytes).toBeLessThan(64000)
    expect(elapsed).toBeLessThan(3000)
  } finally {
    db.close()
  }
}, 30000)
