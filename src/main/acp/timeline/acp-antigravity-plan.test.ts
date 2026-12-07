import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  ACP_STANDARD_PLAN_ID,
  acpNamedPlanId,
  readAntigravityPlanFrame
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import { journalPayload } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { unhandledProviderFrameJournalItem } from '../../native-chat/agent-session-wire/providers/unhandled-provider-frame'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../../native-chat/agent-session-journal/journal-domain-current-item'
import { runJournalTransaction } from '../../native-chat/agent-session-journal/database/journal-database'
import { JournalSqlScope } from '../../native-chat/agent-session-journal/journal-sql-scope'
import { readJournalDomainLatestTaskList } from '../../native-chat/agent-session-journal/journal-domain-latest-task-list'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const dbs: Database.Database[] = []
afterEach(() => dbs.splice(0).forEach((db) => db.close()))

const send = (t: AcpTimelineTranslator, update: Record<string, unknown>, at = 1) =>
  t.notification('session/update', { sessionId: t.providerSessionId, update }, at)
const itemOf = (events: ReturnType<typeof send>) => events.find((e) => e.type === 'item.update')
const entry = (content: string, status: string) => ({ content, priority: 'high', status })

it('assigns distinct replay-safe snapshot keys and scopes standard plan to Antigravity', () => {
  const replay = () => {
    const t = new AcpTimelineTranslator({
      sessionId: 's1',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      numbersMessages: true
    })
    t.openPrompt('m1', 100)
    const emit = (status: string, at: number) => {
      const plan = { type: 'items', planId: ' b ', entries: [entry('Build', status)] }
      return itemOf(send(t, { sessionUpdate: 'plan_update', plan }, at))
    }
    const std = itemOf(
      send(t, { sessionUpdate: 'plan', entries: [entry('Build', 'in_progress')] }, 103)
    )
    return [emit('in_progress', 101), emit('completed', 102), std] as const
  }
  const [[a1, a2, std], [b1, b2]] = [replay(), replay()]
  const key = (e: typeof a1) => (e && 'item' in e ? e.item : undefined)
  expect([key(a1), key(a2)]).toEqual([key(b1), key(b2)])
  expect(key(a1)).not.toBe(key(a2))
  expect(a2 && 'body' in a2 ? a2.body : undefined).toEqual({
    kind: 'tool-call',
    name: 'update_steps',
    state: 'completed',
    input: { planId: acpNamedPlanId('b'), steps: [{ title: 'Build', status: 'completed' }] }
  })
  expect(std && 'body' in std ? std.body : undefined).toMatchObject({
    kind: 'tool-call',
    name: 'update_steps',
    input: { planId: ACP_STANDARD_PLAN_ID }
  })

  const gen = new AcpTimelineTranslator({ sessionId: 's2', dialect: GENERIC_ACP_DIALECT })
  gen.openPrompt('m1', 100)
  const g = itemOf(send(gen, { sessionUpdate: 'plan', entries: [entry('Build', 'in_progress')] }))
  expect(g && 'body' in g ? g.body : undefined).toEqual({
    kind: 'status',
    presentation: 'plan-document',
    text: '- [~] Build'
  })
})

it('orders markdown plan_update keys before content so truncated frames clear and keep _meta', () => {
  const t = new AcpTimelineTranslator({ sessionId: 's1', dialect: ANTIGRAVITY_ACP_DIALECT })
  t.openPrompt('m1', 100)
  const plan = { content: 'a'.repeat(30_000), planId: 'big', type: 'markdown' }
  const frame = send(t, { sessionUpdate: 'plan_update', _meta: { src: 't' }, plan }, 102).find(
    (e) => e.type === 'provider.frame'
  )
  expect(frame?.type === 'provider.frame' ? frame.payload : undefined).toMatchObject({
    _meta: { src: 't' }
  })
  const bounded =
    frame?.type === 'provider.frame'
      ? unhandledProviderFrameJournalItem('antigravity', frame.frameKind, frame.payload)
      : null
  expect(bounded?.body.providerFrame?.payload.truncated).toBe(true)
  expect(readAntigravityPlanFrame(bounded?.body.providerFrame)).toEqual({
    kind: 'removed',
    planId: acpNamedPlanId('big')
  })

  // Oversized `_meta` on `plan_removed` still keeps top-level `planId` in the truncated head.
  const rmFrame = send(
    t,
    { sessionUpdate: 'plan_removed', _meta: { blob: 'z'.repeat(20_000) }, planId: ' big ' },
    103
  ).find((e) => e.type === 'provider.frame')
  const rmBounded =
    rmFrame?.type === 'provider.frame'
      ? unhandledProviderFrameJournalItem('antigravity', rmFrame.frameKind, rmFrame.payload)
      : null
  expect(rmBounded?.body.providerFrame?.payload.truncated).toBe(true)
  expect(readAntigravityPlanFrame(rmBounded?.body.providerFrame)).toEqual({
    kind: 'removed',
    planId: acpNamedPlanId('big')
  })

  // Empty `plan` and empty-items `plan_update` with >16 KiB `_meta` still clear when truncated.
  const emptyItems = send(
    t,
    {
      sessionUpdate: 'plan_update',
      _meta: { blob: 'z'.repeat(20_000) },
      plan: { _meta: { pad: 'y'.repeat(20_000) }, entries: [], planId: 'big', type: 'items' }
    },
    104
  ).find((e) => e.type === 'provider.frame')
  const emptyItemsBounded =
    emptyItems?.type === 'provider.frame'
      ? unhandledProviderFrameJournalItem('antigravity', emptyItems.frameKind, emptyItems.payload)
      : null
  expect(emptyItemsBounded?.body.providerFrame?.payload.truncated).toBe(true)
  expect(readAntigravityPlanFrame(emptyItemsBounded?.body.providerFrame)).toEqual({
    kind: 'removed',
    planId: acpNamedPlanId('big')
  })

  const emptyStd = send(
    t,
    {
      sessionUpdate: 'plan',
      _meta: { blob: 'z'.repeat(20_000) },
      entries: [{ content: '   ', priority: 'medium', status: 'pending' }]
    },
    105
  ).find((e) => e.type === 'provider.frame')
  const emptyStdBounded =
    emptyStd?.type === 'provider.frame'
      ? unhandledProviderFrameJournalItem('antigravity', emptyStd.frameKind, emptyStd.payload)
      : null
  expect(emptyStdBounded?.body.providerFrame?.payload.truncated).toBe(true)
  expect(readAntigravityPlanFrame(emptyStdBounded?.body.providerFrame)).toEqual({
    kind: 'removed',
    planId: ACP_STANDARD_PLAN_ID
  })
})

it('preserves turn-scoped TodoWrite across thread status rows and clears removed plans', () => {
  const db = new Database(':memory:')
  dbs.push(db)
  migrateJournalDomainSchema(db)
  const target = { sessionId: 'chat', epoch: 'epoch' }
  db.prepare(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence) VALUES('chat','workspace','epoch',20,1)`
  ).run()
  const write = (
    itemId: string,
    seq: number,
    body: AgentJournalRenderItem['body'],
    turnId?: string
  ) => {
    const scope = turnId ? { turnScope: { kind: 'turn' as const, turnItemId: turnId } } : {}
    const item: AgentJournalRenderItem = {
      itemId,
      revision: 1,
      sequence: seq,
      observedAt: seq,
      body,
      ...scope
    }
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, target, { item, hidden: false, ownerFence: 1 })
    )
  }
  const call = (name: string, input: unknown): AgentJournalRenderItem['body'] => ({
    kind: 'tool-call',
    name,
    state: 'completed',
    input
  })
  const rm = (id: string, seq: number, planId: string) => {
    const payload = journalPayload(JSON.stringify({ sessionUpdate: 'plan_removed', planId }))
    const pf = { provider: 'antigravity', kind: 'plan_removed', payload }
    write(id, seq, { kind: 'status', text: 'antigravity · plan_removed', providerFrame: pf }, 't2')
  }
  const todo = call('TodoWrite', { todos: [{ content: 'Ship', status: 'in_progress' }] })
  write('todo', 1, todo, 't1')
  write('st', 2, { kind: 'status', text: 'notice' })
  write('sh', 3, call('Bash', { command: 'ls' }), 't1')
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  expect(readJournalDomainLatestTaskList(scope)).toEqual({
    tasks: [{ content: 'Ship', status: 'in_progress' }]
  })
  const planA = { planId: acpNamedPlanId('A'), steps: [{ title: 'A', status: 'in_progress' }] }
  const planB = { planId: acpNamedPlanId('B'), steps: [{ title: 'B', status: 'pending' }] }
  write('a', 10, call('update_steps', planA), 't2')
  write('b', 11, call('update_steps', planB), 't2')
  rm('rm-b', 12, 'B')
  for (let i = 0; i < 135; i++) {
    write(`noise-${i}`, 13 + i, { kind: 'status', text: 'noise' }, 't2')
  }
  expect(readJournalDomainLatestTaskList(scope)).toEqual({
    planId: acpNamedPlanId('A'),
    tasks: [{ content: 'A', status: 'in_progress' }]
  })
  rm('rm-a', 200, 'A')
  expect(readJournalDomainLatestTaskList(scope)).toEqual({ tasks: [] })
})
