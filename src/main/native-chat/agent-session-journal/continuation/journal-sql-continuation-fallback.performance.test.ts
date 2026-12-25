import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { runJournalTransaction } from '../database/journal-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import { appendJournalTextTail } from '../text-tail/journal-text-tail'

const TARGET = { sessionId: 'chat-perf-fallback', epoch: 'epoch-1' }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('continuation handoff projection and single-read tail performance contracts', () => {
  // #54821 rejected handovers and accepted commands previously grew the number of prompt probes.
  it('seeks directly past declined handovers and accepted commands at N and 10N', () => {
    for (const count of [1_000, 10_000]) {
      const db = new Database(':memory:')
      try {
        migrateJournalDomainSchema(db)
        const prefix = [TARGET.sessionId, TARGET.epoch] as const
        db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
          VALUES(?,?,?,?,1)`).run(TARGET.sessionId, 'workspace-perf', TARGET.epoch, count * 2 + 302)
        const insert = db.prepare(`INSERT INTO journal_items(
          session_id,epoch,item_id,revision,sequence,sequence_index,ordinal,kind,message_role,prompt,owner_fence,payload_json
        ) VALUES(?,?,?,1,?,0,?,?,?,?,1,?)`)
        const attempt = db.prepare(`INSERT INTO journal_submission_attempts(
          session_id,epoch,message_id,attempt_sequence,attempt_index,current,item_id,ordinal,submitted_at,
          submitted_sequence,accepted_sequence,fingerprint,dispatch_state,payload_json,dispatch_fence
        ) VALUES(?,?,?,1,0,1,?,?,?,?,?,?,?,'{}',1)`)
        const add = (itemId: string, sequence: number, body: AgentJournalRenderItem['body']) => {
          insert.run(
            ...prefix,
            itemId,
            sequence,
            sequence,
            body.kind,
            body.kind === 'message' ? body.role : null,
            Number(body.kind === 'message' && !body.command),
            JSON.stringify({ itemId, sequence, revision: 1, observedAt: sequence, body })
          )
        }
        const prose = {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'prior prompt' }]
        } satisfies AgentJournalRenderItem['body']
        const compact = { ...prose, command: { name: 'compact' } }
        const addAttempt = (id: string, sequence: number, state: string) =>
          attempt.run(...prefix, id, id, sequence, sequence, sequence, sequence, id, state)
        runJournalTransaction(db, () => {
          add('ordinary', 1, prose)
          addAttempt('ordinary', 1, 'rejected')
          add('imported', 2, prose)
          for (let i = 0; i < count; i++) {
            const id = `rejected-${i}`
            const sequence = 3 + 2 * i
            add(id, sequence, prose)
            addAttempt(id, sequence, 'rejected')
          }
          for (let i = 0; i < 300; i++) {
            add(`tool-${i}`, count * 2 + i + 3, {
              kind: 'tool-call',
              name: 'shell',
              input: {},
              state: 'completed'
            })
          }
        })
        let probes = 0
        db.function('count_prompt_visit', (fence) => {
          probes++
          return fence
        })
        const prepare = db.prepare.bind(db)
        vi.spyOn(db, 'prepare').mockImplementation((sql) =>
          prepare(
            sql.includes('FROM journal_delivered_prompts INDEXED BY')
              ? sql.replace('owner_fence<?', 'count_prompt_visit(owner_fence)<?')
              : sql
          )
        )
        const boundary = { beforeFence: 2, excludeSubmission: 'current' }
        const check = () =>
          readJournalDomainContinuation(db, TARGET, {
            kind: 'continuation-context',
            boundary: { ...boundary, checkHistoryOnly: true }
          })
        const handoff = () =>
          readJournalDomainContinuation(db, TARGET, {
            kind: 'continuation-context',
            boundary: { ...boundary, excludeStatus: true, maxReplyBytes: 128 * 1024 }
          })
        expect(check()).toMatchObject({ context: { hasConversationHistory: true } })
        expect(handoff()).toMatchObject({
          context: {
            items: expect.arrayContaining([expect.objectContaining({ itemId: 'imported' })])
          }
        })
        expect(probes).toBe(3)

        db.prepare("UPDATE journal_items SET hidden=1 WHERE item_id='imported'").run()
        probes = 0
        expect(check()).toMatchObject({ context: { hasConversationHistory: false } })
        expect(probes).toBe(0)
        db.prepare(
          "UPDATE journal_submission_attempts SET dispatch_state='accepted' WHERE item_id='ordinary'"
        ).run()
        runJournalTransaction(db, () => {
          for (let i = 0; i < count; i++) {
            const id = `compact-${i}`
            const sequence = 4 + 2 * i
            add(id, sequence, compact)
            addAttempt(id, sequence, 'accepted')
          }
        })
        expect(handoff()).toMatchObject({
          context: {
            items: expect.arrayContaining([expect.objectContaining({ itemId: 'ordinary' })])
          }
        })
        expect(probes).toBe(2)
      } finally {
        vi.restoreAllMocks()
        db.close()
      }
    }
  })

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
