import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { JournalContinuationBoundary } from './journal-reads'
import { migrateJournalDomainSchema } from './database/journal-domain-migrations'
import { writeJournalDomainCurrentItem } from './items/journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import {
  journalDomainContextHead,
  readJournalDomainContinuation
} from './continuation/journal-sql-continuation-context'
import { readHomeSummarySource, homeSummaryPrompt } from '../../bots/bot-home-summary'

it('summarizes bounded real journal prose and rejects changed or unavailable source snapshots', async () => {
  const db = new Database(':memory:')
  const target = { sessionId: 'home', epoch: 'epoch' }
  try {
    migrateJournalDomainSchema(db)
    db.prepare(
      'INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES(?,?,?,300,1)'
    ).run('home', 'folder:bot', 'epoch')
    runJournalTransaction(db, () => {
      for (let sequence = 1; sequence <= 300; sequence++) {
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId: `message-${sequence}`,
            sequence,
            revision: 1,
            observedAt: sequence,
            body: {
              kind: 'message',
              role: sequence % 2 ? 'user' : 'assistant',
              blocks: [
                {
                  type: 'text',
                  text:
                    sequence === 300
                      ? 'Next: review PR 42.'
                      : `Older discussion ${sequence}: ${'x'.repeat(1000)}`
                }
              ]
            }
          },
          hidden: false,
          ownerFence: 1
        })
      }
    })
    const reads = {
      continuationContext: async (boundary: JournalContinuationBoundary | undefined) => {
        const answer = readJournalDomainContinuation(db, target, {
          kind: 'continuation-context',
          boundary
        })
        if (answer.kind !== 'continuation-context') {
          throw new Error('Wrong journal reply')
        }
        return answer.context
      },
      cursor: async () => journalDomainContextHead(db, target)
    }
    const source = await readHomeSummarySource('home', reads)
    expect(source.truncated).toBe(true)
    expect(source.messages.at(-1)?.text).toBe('Next: review PR 42.')
    expect(homeSummaryPrompt(source)).toContain('Older discussion 1:')
    expect(homeSummaryPrompt(source)).not.toContain('Older discussion 150:')
    expect(Buffer.byteLength(JSON.stringify(source.messages), 'utf8')).toBeLessThanOrEqual(40000)
    await expect(
      readHomeSummarySource('home', {
        ...reads,
        cursor: async () => ({ epoch: 'replaced', sequence: 300 })
      })
    ).rejects.toThrow('changed')
    db.prepare('DELETE FROM journal_prompt_backfill').run()
    db.prepare('INSERT INTO journal_prompt_backfill(session_id,done) VALUES(?,0)').run('home')
    await expect(readHomeSummarySource('home', reads)).rejects.toThrow('unavailable')
  } finally {
    db.close()
  }
})
