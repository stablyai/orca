import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { readAcpPlanFrame } from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { unhandledProviderFrameJournalItem } from '../../native-chat/agent-session-wire/providers/unhandled-provider-frame'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../../native-chat/agent-session-journal/items/journal-domain-current-item'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/chat-reads/journal-sql-scope'
import { readJournalDomainLatestTaskList } from '../../native-chat/agent-session-journal/journal-domain-latest-task-list'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { OMP_ACP_DIALECT } from '../acp-dialects/omp-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const dbs: Database.Database[] = []
afterEach(() => dbs.splice(0).forEach((db) => db.close()))

const send = (t: AcpTimelineTranslator, update: Record<string, unknown>, at = 1) =>
  t.notification('session/update', { sessionId: t.providerSessionId, update }, at)
const entry = (content: string, status: string) => ({ content, priority: 'high', status })

function openJournal() {
  const db = new Database(':memory:')
  dbs.push(db)
  migrateJournalDomainSchema(db)
  const target = { sessionId: 'chat', epoch: 'epoch' }
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES('chat','workspace','epoch',20,1)`
  ).run()
  const write = (itemId: string, seq: number, body: AgentJournalRenderItem['body']) =>
    writeJournalDomainCurrentItem(db, target, {
      item: {
        itemId,
        revision: 1,
        sequence: seq,
        observedAt: seq,
        body,
        turnScope: { kind: 'turn', turnItemId: 't2' }
      },
      hidden: false,
      ownerFence: 1
    })
  return { db, write, scope: new JournalSqlScope(db, target.sessionId, target.epoch) }
}

it('translates Antigravity ACP plans with replay-safe keys and minimal non-truncating clears', () => {
  const replay = () => {
    const t = new AcpTimelineTranslator({
      sessionId: 's1',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    t.openPrompt('m1', 100)
    const upd = (status: string, at: number) =>
      send(
        t,
        {
          sessionUpdate: 'plan_update',
          plan: { type: 'items', planId: ' b ', entries: [entry('Build', status)] }
        },
        at
      ).find((e) => e.type === 'item.update')
    const std = send(
      t,
      { sessionUpdate: 'plan', entries: [entry('Build', 'in_progress')] },
      103
    ).find((e) => e.type === 'item.update')
    return [t, upd('in_progress', 101), upd('completed', 102), std] as const
  }
  const [[t, a1, a2, std], [, b1, b2]] = [replay(), replay()]
  const key = (e: typeof a1) => (e && 'item' in e ? e.item : undefined)
  expect([key(a1), key(a2)]).toEqual([key(b1), key(b2)])
  expect(key(a1)).not.toBe(key(a2))
  expect(a2 && 'body' in a2 ? a2.body : undefined).toEqual({
    kind: 'tool-call',
    name: 'update_steps',
    state: 'completed',
    input: { planId: 'acp-plan:b', steps: [{ title: 'Build', status: 'completed' }] }
  })
  expect(std && 'body' in std ? std.body : undefined).toMatchObject({
    kind: 'tool-call',
    name: 'update_steps',
    input: { planId: 'acp-plan-default' }
  })

  const bigMeta = { b: 'z'.repeat(20_000) }
  for (const [update, planId] of [
    [
      {
        sessionUpdate: 'plan_update',
        _meta: bigMeta,
        plan: { type: 'markdown', planId: ' big ', content: 'a'.repeat(30_000) }
      },
      'acp-plan:big'
    ],
    [
      { sessionUpdate: 'plan', _meta: bigMeta, entries: [entry('   ', 'pending')] },
      'acp-plan-default'
    ]
  ] as const) {
    const frame = send(t, update, 105).find((e) => e.type === 'provider.frame')
    const bounded =
      frame?.type === 'provider.frame'
        ? unhandledProviderFrameJournalItem('antigravity', frame.frameKind, frame.payload)
        : null
    expect(bounded?.body.providerFrame?.payload.truncated).toBe(false)
    expect(readAcpPlanFrame(bounded?.body.providerFrame)).toEqual({
      kind: 'removed',
      planId
    })
  }

  const gen = new AcpTimelineTranslator({ sessionId: 's2', dialect: GENERIC_ACP_DIALECT })
  gen.openPrompt('m1', 100)
  const g = send(gen, { sessionUpdate: 'plan', entries: [entry('Build', 'in_progress')] }).find(
    (e) => e.type === 'item.update'
  )
  expect(g && 'body' in g ? g.body : undefined).toEqual({
    kind: 'status',
    presentation: 'plan-document',
    text: '- [~] Build'
  })
})

it('keeps SQLite plan removals effective past >128 unrelated status rows', () => {
  const { db, write, scope } = openJournal()
  const plan = (id: string, status: string): AgentJournalRenderItem['body'] => ({
    kind: 'tool-call',
    name: 'update_steps',
    state: 'completed',
    input: { planId: `acp-plan:${id}`, steps: [{ title: id, status }] }
  })
  const rm = (id: string, seq: number, planId: string) =>
    write(id, seq, {
      kind: 'status',
      text: 'antigravity · plan_removed',
      providerFrame: {
        provider: 'antigravity',
        kind: 'plan_removed',
        payload: journalPayload(JSON.stringify({ sessionUpdate: 'plan_removed', planId }))
      }
    })

  runJournalTransaction(db, () => {
    write('a', 10, plan('A', 'in_progress'))
    write('b', 11, plan('B', 'pending'))
    rm('rm-b', 12, 'B')
    for (let i = 0; i < 135; i++) {
      write(`n-${i}`, 13 + i, { kind: 'status', text: 'noise' })
    }
  })
  expect(readJournalDomainLatestTaskList(scope)).toEqual({
    planId: 'acp-plan:A',
    tasks: [{ content: 'A', status: 'in_progress' }]
  })
  runJournalTransaction(db, () => rm('rm-a', 200, 'A'))
  expect(readJournalDomainLatestTaskList(scope)).toEqual({ tasks: [] })
  runJournalTransaction(db, () => write('a2', 201, plan('A', 'done')))
  expect(readJournalDomainLatestTaskList(scope)).toEqual({
    planId: 'acp-plan:A',
    tasks: [{ content: 'A', status: 'completed' }]
  })
})

it("keeps OMP's todo plan as the chat's task list until OMP clears it", () => {
  const t = new AcpTimelineTranslator({ sessionId: 's3', dialect: OMP_ACP_DIALECT })
  t.openPrompt('m1', 100)
  const listed = send(t, { sessionUpdate: 'plan', entries: [entry('Build', 'in_progress')] }).find(
    (e) => e.type === 'item.update'
  )
  const plan = listed && 'body' in listed ? listed.body : undefined
  expect(plan).toEqual({
    kind: 'tool-call',
    name: 'update_steps',
    state: 'completed',
    input: { planId: 'acp-plan-default', steps: [{ title: 'Build', status: 'in_progress' }] }
  })
  const cleared = send(t, { sessionUpdate: 'plan', entries: [] }, 2).find(
    (e) => e.type === 'provider.frame'
  )
  const clear =
    cleared?.type === 'provider.frame'
      ? unhandledProviderFrameJournalItem('omp', cleared.frameKind, cleared.payload)
      : null
  expect(readAcpPlanFrame(clear?.body.providerFrame)).toEqual({
    kind: 'removed',
    planId: 'acp-plan-default'
  })

  const { db, write, scope } = openJournal()
  runJournalTransaction(db, () => write('plan', 10, plan!))
  expect(readJournalDomainLatestTaskList(scope)).toEqual({
    planId: 'acp-plan-default',
    tasks: [{ content: 'Build', status: 'in_progress' }]
  })
  runJournalTransaction(db, () => write('clear', 11, clear!.body))
  expect(readJournalDomainLatestTaskList(scope)).toEqual({ tasks: [] })
})
