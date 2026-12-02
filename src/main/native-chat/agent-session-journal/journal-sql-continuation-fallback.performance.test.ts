import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from './database/journal-database'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { appendJournalTextTail } from './journal-text-tail'

const TARGET = { sessionId: 'chat-perf-fallback', epoch: 'epoch-1' }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('continuation handoff projection and single-read tail performance contracts', () => {
  it('reads journal_text_tail at most once when a 64 KiB or 640 KiB streamed message is rejected during the tail pass', () => {
    for (const totalBytes of [64 * 1024, 640 * 1024]) {
      const db = new Database(':memory:')
      try {
        migrateJournalDomainSchema(db)
        db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
          VALUES(?,?,?,?,1)`).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, 3)
        const baseBytes = Math.ceil(totalBytes * 0.6)
        const tailBytes = totalBytes - baseBytes
        runJournalTransaction(db, () => {
          writeJournalDomainCurrentItem(db, TARGET, {
            item: {
              itemId: 'submission:m-origin',
              revision: 1,
              sequence: 1,
              observedAt: 1,
              body: {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'text', text: 'Summarize the migration plan.' }]
              }
            },
            hidden: false,
            ownerFence: 1
          })
          const baseText = `STREAM-START ${'b'.repeat(baseBytes)}`
          const streamedBase: AgentJournalRenderItem = {
            itemId: 'assistant-streamed',
            revision: 1,
            sequence: 2,
            observedAt: 2,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: baseText }]
            }
          }
          writeJournalDomainCurrentItem(db, TARGET, {
            item: streamedBase,
            hidden: false,
            ownerFence: 1
          })
          const appended = appendJournalTextTail(db, TARGET, {
            ...streamedBase,
            revision: 2,
            body: {
              kind: 'message',
              role: 'assistant',
              blocks: [{ type: 'text', text: `${baseText}${'s'.repeat(tailBytes)} STREAM-END` }]
            }
          })
          expect(appended).toBe(true)
          writeJournalDomainCurrentItem(db, TARGET, {
            item: {
              itemId: 'tool-latest',
              revision: 1,
              sequence: 3,
              observedAt: 3,
              body: {
                kind: 'tool-call',
                name: 'shell',
                callId: 'tool-latest',
                input: { command: 'echo ok' },
                state: 'completed',
                output: {
                  head: 't'.repeat(24 * 1024),
                  byteLength: 24 * 1024,
                  digest: 'd-tool-latest',
                  truncated: false
                }
              }
            },
            hidden: false,
            ownerFence: 1
          })
        })

        let textTailReads = 0
        const realPrepare = db.prepare.bind(db)
        vi.spyOn(db, 'prepare').mockImplementation((sql: string) => {
          if (sql.includes('journal_text_tail')) {
            textTailReads++
          }
          return realPrepare(sql)
        })

        const maxReplyBytes = 48 * 1024
        const result = readJournalDomainContinuation(db, TARGET, {
          kind: 'continuation-context',
          boundary: {
            beforeFence: 2,
            excludeSubmission: 'current',
            maxReplyBytes,
            excludeStatus: true,
            maxScanRows: 256
          }
        })
        expect(result.kind).toBe('continuation-context')
        if (result.kind !== 'continuation-context') {
          return
        }
        expect(textTailReads).toBe(1)
        const ids = result.context.items.map((item) => item.itemId)
        expect(ids).toContain('submission:m-origin')
        expect(ids).toContain('assistant-streamed')
        expect(Buffer.byteLength(JSON.stringify(result.context.items), 'utf8')).toBeLessThanOrEqual(
          maxReplyBytes
        )
      } finally {
        vi.restoreAllMocks()
        db.close()
      }
    }
  })
})
