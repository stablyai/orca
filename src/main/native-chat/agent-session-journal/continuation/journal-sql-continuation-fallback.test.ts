import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import type { JournalContinuationBoundary } from '../journal-reads'
import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../item-lifecycle/journal-payload-bounds'

const target = { sessionId: 'chat', epoch: 'epoch' }
const fence = { beforeFence: 2, excludeSubmission: 'current' }

function item(
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body']
): AgentJournalRenderItem {
  return { itemId, sequence, revision: 1, observedAt: sequence, body }
}

function message(
  itemId: string,
  sequence: number,
  role: 'user' | 'assistant',
  blocks: AgentJournalMessageItem['blocks'],
  itemOwner?: AgentJournalMessageItem['itemOwner']
): AgentJournalRenderItem {
  return item(itemId, sequence, { kind: 'message', role, blocks, itemOwner })
}

function toolTail(start: number, count: number, bytes = 2): AgentJournalRenderItem[] {
  return Array.from({ length: count }, (_, index) =>
    item(`tool-${index}`, start + index, {
      kind: 'tool-call',
      name: 'shell',
      callId: `call-${index}`,
      input: { command: 'run check' },
      state: 'completed',
      output: { head: 'o'.repeat(bytes), byteLength: bytes, digest: 'tool', truncated: false }
    })
  )
}

function withJournal(items: AgentJournalRenderItem[], run: (db: Database.Database) => void): void {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.prepare(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES(?,?,?,?,2)`).run(
      target.sessionId,
      'workspace',
      target.epoch,
      items.at(-1)?.sequence ?? 0
    )
    runJournalTransaction(db, () => {
      for (const entry of items) {
        writeJournalDomainCurrentItem(db, target, { item: entry, hidden: false, ownerFence: 1 })
      }
    })
    run(db)
  } finally {
    db.close()
  }
}

function read(db: Database.Database, boundary?: JournalContinuationBoundary) {
  const result = readJournalDomainContinuation(db, target, {
    kind: 'continuation-context',
    boundary
  })
  if (result.kind !== 'continuation-context') {
    throw new Error('expected continuation context')
  }
  return result.context
}

function handoff(db: Database.Database, maxReplyBytes = 128 * 1024, maxScanRows = 256) {
  const context = read(db, { ...fence, maxReplyBytes, maxScanRows, excludeStatus: true })
  expect(Buffer.byteLength(JSON.stringify(context.items))).toBeLessThanOrEqual(maxReplyBytes)
  return context
}

it('finds imported prompts behind a tool tail and respects clear, hidden and owner fences', () => {
  const prompt = message('imported-prompt', 1, 'user', [{ type: 'text', text: 'Keep this plan.' }])
  withJournal([prompt, ...toolTail(2, 300)], (db) => {
    const history = () => read(db, { ...fence, checkHistoryOnly: true }).hasConversationHistory
    expect(history()).toBe(true)
    const setFence = db.prepare(
      "UPDATE journal_items SET owner_fence=? WHERE item_id='imported-prompt'"
    )
    setFence.run(2)
    expect(history()).toBe(false)
    expect(handoff(db).items.some(({ itemId }) => itemId === prompt.itemId)).toBe(false)
    setFence.run(1)
    const setHidden = db.prepare(
      "UPDATE journal_items SET hidden=? WHERE item_id='imported-prompt'"
    )
    setHidden.run(1)
    expect(history()).toBe(false)
    expect(handoff(db).items.some(({ itemId }) => itemId === prompt.itemId)).toBe(false)
    setHidden.run(0)
    runJournalTransaction(db, () =>
      writeJournalDomainCurrentItem(db, target, {
        item: item('clear', 302, {
          kind: 'status',
          text: 'Cleared context',
          contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 302 }
        }),
        hidden: false,
        ownerFence: 1
      })
    )
    expect(history()).toBe(false)
    expect(handoff(db).items).toEqual([])
  })
})

it('reclaims space for a missing prompt when the tail already contains the latest assistant prose', () => {
  const prompt = message('prompt', 1, 'user', [{ type: 'text', text: 'Summarize the plan.' }])
  const reply = message('reply', 14, 'assistant', [{ type: 'text', text: 'Keep the exit checks.' }])
  withJournal([prompt, ...toolTail(2, 12, 550), reply], (db) => {
    const context = handoff(db, 2_000)
    expect(context.truncated).toBe(true)
    expect(context.items.at(0)).toEqual(prompt)
    expect(context.items.at(-1)).toEqual(reply)
  })
})

it('recovers earlier prose when a scanned image-only assistant reply fills the tail', () => {
  const reply = message('reply', 1, 'assistant', [{ type: 'text', text: 'Keep the exit checks.' }])
  const prompt = message('prompt', 2, 'user', [{ type: 'text', text: 'Summarize the plan.' }])
  const image = message('image', 3, 'assistant', [
    { type: 'image-ref', alt: 'Flow', path: 'flow.png' }
  ])
  withJournal([reply, prompt, image], (db) => {
    expect(handoff(db, 2_000, 2).items).toEqual([reply, prompt, image])
  })
})

it('preserves middle prose and compact image references in a message too large to hydrate intact', () => {
  const compact: AgentJournalMessageItem['blocks'] = [
    { type: 'image-ref', url: 'https://example.test/chart.png', alt: 'chart' },
    { type: 'image-ref', path: 'diagram.png' },
    { type: 'image-ref', url: 'https://example.test/output.png' }
  ]
  const text = { type: 'text', text: 'Keep this instruction.' } as const
  const largeImage = `data:image/png;base64,${'x'.repeat(256 * 1024)}`
  const messageBlocks: AgentJournalMessageItem['blocks'] = [
    compact[0]!,
    text,
    { type: 'image-ref', url: largeImage },
    ...compact.slice(1)
  ]
  const reply = message('reply', 1, 'assistant', messageBlocks)
  withJournal([reply], (db) => {
    expect(handoff(db).items[0]?.body).toMatchObject({
      blocks: [compact[0], text, ...compact.slice(1)]
    })
    for (const boundary of [undefined, { ...fence, maxReplyBytes: 16 * 1024 * 1024 }]) {
      expect(read(db, boundary).items).toEqual([reply])
    }
  })
})

it('preserves image alt text and prose between whitespace instead of carrying inline image bytes', () => {
  const prompt = message('prompt', 1, 'user', [
    {
      type: 'image-ref',
      url: `data:image/png;base64,${'x'.repeat(256 * 1024)}`,
      alt: 'Screenshot of the failed job'
    }
  ])
  const prose = { type: 'text', text: 'Retry the failed job after checking its token.' } as const
  const emptyBlocks = Array.from({ length: 9 }, () => ({
    type: 'text' as const,
    text: ' \u2003'.repeat(5_000)
  }))
  const reply = message('reply', 2, 'assistant', [
    ...emptyBlocks.slice(0, 4),
    prose,
    { type: 'image-ref', url: `data:image/png;base64,${'y'.repeat(256 * 1024)}` },
    ...emptyBlocks.slice(4)
  ])
  withJournal([prompt, reply, ...toolTail(3, 10)], (db) => {
    expect(
      handoff(db, 128 * 1024, 10)
        .items.slice(0, 2)
        .map(({ body }) => body)
    ).toMatchObject([
      { blocks: [{ type: 'image-ref', alt: 'Screenshot of the failed job' }] },
      { blocks: [prose] }
    ])
  })
})

it('reserves actual owner and escaped text bytes before retaining images or tool rows', () => {
  const prompt = message('prompt', 1, 'user', [
    { type: 'text', text: `User prompt ${'\u0000'.repeat(900)}` }
  ])
  const owner = { botId: 'bot-research-1', name: 'Research Bot' }
  const reply = message(
    'reply',
    2,
    'assistant',
    [
      { type: 'image-ref', url: `https://example.test/${'p'.repeat(720)}` },
      { type: 'text', text: `Assistant prose ${'a'.repeat(500)}` }
    ],
    owner
  )
  withJournal([prompt, reply, ...toolTail(3, 8, 400)], (db) => {
    expect(handoff(db, 1_400).items.slice(0, 2)).toMatchObject([
      { itemId: 'prompt' },
      {
        itemId: 'reply',
        body: {
          itemOwner: owner,
          blocks: [{ type: 'text', text: expect.stringContaining('Assistant prose') }]
        }
      }
    ])
  })
})

it('keeps both ends of the newest prompt and reply when they cannot both fit intact', () => {
  const prompt = message('prompt', 1, 'user', [
    { type: 'text', text: `User start ${'u'.repeat(90_000)} User end` }
  ])
  const reply = message('reply', 2, 'assistant', [
    { type: 'text', text: `Reply start ${'r'.repeat(90_000)} Reply end` }
  ])
  withJournal([prompt, reply], (db) => {
    expect(handoff(db).items.map(({ body }) => body)).toMatchObject([
      { blocks: [{ text: expect.stringMatching(/^User start .*User end$/s) }] },
      { blocks: [{ text: expect.stringMatching(/^Reply start .*Reply end$/s) }] }
    ])
  })
})

it('retains later prose when several large blocks compete for the handoff budget', () => {
  const reply = message(
    'reply',
    1,
    'assistant',
    Array.from({ length: 4 }, (_, index) => ({
      type: 'text',
      text: `start-${index} ${'r'.repeat(64 * 1024)} end-${index}`
    }))
  )
  withJournal([reply], (db) => {
    const blocks = Array.from({ length: 4 }, (_, index) => ({
      text: expect.stringMatching(new RegExp(`^start-${index} .*end-${index}$`, 's'))
    }))
    expect(handoff(db).items[0]?.body).toMatchObject({ blocks })
  })
})

it('keeps complete prose and useful tool evidence when only inline images exceed the budget', () => {
  const prose = Array.from({ length: 4 }, (_, index) => ({
    type: 'text' as const,
    text: `${'r'.repeat(14_000)} middle-${index} ${'r'.repeat(14_000)}`
  }))
  const result = {
    type: 'tool-result',
    callId: 'build',
    output: `Build failed${'x'.repeat(16_000)}`
  } as const
  const reply = message('reply', 1, 'assistant', [
    ...prose,
    result,
    ...Array.from({ length: 9 }, () => ({
      type: 'image-ref' as const,
      url: `data:image/png;base64,${'x'.repeat(30_000)}`
    }))
  ])
  withJournal([reply], (db) => {
    expect(handoff(db).items[0]?.body).toMatchObject({ blocks: [...prose, result] })
  })
})

it('leaves room for earlier turns when recent prose exceeds the handoff excerpt size', () => {
  const turns = [
    message('plan', 1, 'user', [{ type: 'text', text: 'Validate the plan in staging.' }]),
    message('prior', 2, 'assistant', [{ type: 'text', text: `Staging ${'a'.repeat(90_000)}` }]),
    message('latest', 3, 'user', [{ type: 'text', text: 'Continue with the plan.' }]),
    message('reply', 4, 'assistant', [{ type: 'text', text: `Continuing ${'b'.repeat(90_000)}` }])
  ]
  withJournal(turns, (db) => {
    expect(handoff(db).items.map(({ itemId }) => itemId)).toEqual([
      'plan',
      'prior',
      'latest',
      'reply'
    ])
  })
})

it('preserves prose and tool evidence before spending the budget on image references', () => {
  const prose = {
    type: 'text',
    text: `${'p'.repeat(320)} Keep staging only. ${'p'.repeat(380)}`
  } as const
  const result = {
    type: 'tool-result',
    callId: 'build',
    output: `Build failure ${'b'.repeat(16_000)}`
  } as const
  const images = Array.from({ length: 300 }, () => ({
    type: 'image-ref' as const,
    url: `https://example.test/${'p'.repeat(520)}`
  }))
  const reply = message('reply', 1, 'assistant', [...images, prose, result])
  withJournal([reply], (db) => {
    expect(handoff(db).items[0]?.body).toMatchObject({
      blocks: expect.arrayContaining([prose, result])
    })
  })
  const largeResult = { ...result, output: `Build failure ${'b'.repeat(30_000)}` }
  const longProse = Array.from({ length: 4 }, () => ({
    type: 'text' as const,
    text: 'p'.repeat(64 * 1024)
  }))
  const longReply = message('reply', 1, 'assistant', [...images, ...longProse, largeResult])
  withJournal([longReply], (db) => {
    expect(handoff(db).items[0]?.body).toMatchObject({
      blocks: expect.arrayContaining([largeResult])
    })
  })
})

it('retains the selected answer on an oversized resolved question', () => {
  const prompt = message('prior', 1, 'user', [{ type: 'text', text: 'Review the plan.' }])
  const question = item('question', 2, {
    kind: 'question',
    question: `Where should this run? ${'q'.repeat(131_000)}`,
    options: [{ id: 'staging', label: 'Keep staging' }],
    resolution: {
      state: 'resolved',
      selectedOptionId: 'staging',
      resolvedBy: 'user',
      resolvedAt: 3
    }
  })
  withJournal([prompt, question], (db) => {
    expect(handoff(db).items[1]?.body).toMatchObject({
      options: [{ id: 'staging', label: 'Keep staging' }],
      resolution: { selectedOptionId: 'staging' }
    })
  })
})

it('recovers an accepted prompt behind command receipts and declined prompts', () => {
  const prior = message('delivered', 1, 'user', [{ type: 'text', text: 'Keep this instruction.' }])
  const commands = Array.from({ length: 64 }, (_, i) =>
    item(`command-${i}`, i + 2, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: '/compact' }],
      command: { name: 'compact' }
    })
  )
  const declines = Array.from({ length: 64 }, (_, i) =>
    message(`declined-${i}`, i + 66, 'user', [{ type: 'text', text: 'Never delivered.' }])
  )
  const inputs = [prior, ...commands, ...declines]
  withJournal([...inputs, ...toolTail(130, 300)], (db) => {
    const insert = db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,item_id,attempt_sequence,attempt_index,current,ordinal,submitted_at,
      submitted_sequence,accepted_sequence,dispatch_state,fingerprint,payload_json,dispatch_fence
    ) VALUES(?,?,?,?,?,0,1,?,?,?,?,?,?,'{}',1)`)
    runJournalTransaction(db, () => {
      for (const { itemId, sequence } of inputs) {
        const accepted = sequence < 66
        insert.run(
          target.sessionId,
          target.epoch,
          itemId,
          itemId,
          sequence,
          sequence,
          sequence,
          sequence,
          accepted ? sequence : null,
          accepted ? 'accepted' : 'rejected',
          itemId
        )
      }
    })
    expect(handoff(db, 128 * 1024, 256).items[0]?.itemId).toBe('delivered')
  })
})

it('pins the earliest delivered prompt when more than 256 rows follow it', () => {
  const first = message('first-prompt', 1, 'user', [
    { type: 'text', text: 'Original request and constraints.' }
  ])
  const later = message('later-prompt', 280, 'user', [{ type: 'text', text: 'Continue step 4.' }])
  const reply = message('later-reply', 281, 'assistant', [
    { type: 'text', text: 'Working on step 4.' }
  ])
  withJournal([first, ...toolTail(2, 270), later, reply], (db) => {
    const context = handoff(db)
    expect(context.truncated).toBe(true)
    expect(context.items.at(0)?.itemId).toBe('first-prompt')
    expect(context.items.map(({ itemId }) => itemId)).toEqual(
      expect.arrayContaining(['first-prompt', 'later-prompt', 'later-reply'])
    )
  })
})

it('does not restore an older plan frame when a newer plan frame does not fit the budget', () => {
  const olderHead = JSON.stringify({ plan: [{ step: 'Stale step', status: 'pending' }] })
  const newerHead = JSON.stringify({
    plan: [{ step: `Current step ${'c'.repeat(700)}`, status: 'inProgress' }]
  })
  const prompt = message('prompt', 1, 'user', [
    { type: 'text', text: `Ship the fix ${'p'.repeat(450)}` }
  ])
  const olderPlan = item('older-plan', 2, {
    kind: 'status',
    text: 'Plan updated',
    providerFrame: {
      provider: 'codex',
      kind: 'notification:turn/plan/updated',
      payload: {
        head: olderHead,
        byteLength: Buffer.byteLength(olderHead, 'utf8'),
        digest: 'd-older',
        truncated: false
      }
    }
  })
  const newerPlan = item('newer-plan', 3, {
    kind: 'status',
    text: 'Plan updated',
    providerFrame: {
      provider: 'codex',
      kind: 'notification:turn/plan/updated',
      payload: {
        head: newerHead,
        byteLength: Buffer.byteLength(newerHead, 'utf8'),
        digest: 'd-newer',
        truncated: false
      }
    }
  })
  const reply = message('reply', 4, 'assistant', [{ type: 'text', text: 'Working on it.' }])
  withJournal([prompt, olderPlan, newerPlan, reply], (db) => {
    const context = handoff(db, 1_550)
    const ids = context.items.map(({ itemId }) => itemId)
    expect(ids).toEqual(['prompt', 'reply'])
  })
})

it('preserves a newer valid plan frame when an older plan frame exceeds the row size cap', () => {
  const planItem = (itemId: string, sequence: number, step: string) => {
    const head = JSON.stringify({ plan: [{ step, status: 'inProgress' }] })
    return item(itemId, sequence, {
      kind: 'status',
      text: 'Plan updated',
      providerFrame: {
        provider: 'codex',
        kind: 'notification:turn/plan/updated',
        payload: {
          head,
          byteLength: Buffer.byteLength(head, 'utf8'),
          digest: itemId,
          truncated: false
        }
      }
    })
  }
  const prompt = message('prompt', 1, 'user', [{ type: 'text', text: 'Continue work.' }])
  const oldestPlan = planItem('oldest-plan', 2, 'Oldest step')
  const oversizedPlan = planItem('oversized-plan', 3, `Huge step ${'h'.repeat(70_000)}`)
  const newerPlan = planItem('newer-plan', 4, 'Current step')
  const reply = message('reply', 5, 'assistant', [{ type: 'text', text: 'On it.' }])
  withJournal([prompt, oldestPlan, oversizedPlan, newerPlan, reply], (db) => {
    const ids = handoff(db).items.map(({ itemId }) => itemId)
    expect(ids).toEqual(['prompt', 'newer-plan', 'reply'])
  })
})

it('does not let a dropped failed TodoWrite suppress an older completed TodoWrite', () => {
  const prompt = message('prompt', 1, 'user', [
    { type: 'text', text: `Ship the fix ${'p'.repeat(450)}` }
  ])
  const olderTodo = item('older-todo', 2, {
    kind: 'tool-call',
    name: 'TodoWrite',
    callId: 'c-old',
    state: 'completed',
    input: { todos: [{ content: 'Keep this task', status: 'in_progress' }] }
  })
  const failedTodo = item('failed-todo', 3, {
    kind: 'tool-call',
    name: 'TodoWrite',
    callId: 'c-fail',
    state: 'failed',
    input: { todos: [{ content: `Failed task ${'f'.repeat(700)}`, status: 'pending' }] }
  })
  const reply = message('reply', 4, 'assistant', [{ type: 'text', text: 'Working on it.' }])
  withJournal([prompt, olderTodo, failedTodo, reply], (db) => {
    const ids = handoff(db, 1_550).items.map(({ itemId }) => itemId)
    expect(ids).toEqual(['prompt', 'older-todo', 'reply'])
  })
})

it('suppresses older plans behind a truncated Codex plan frame while keeping a newer intact plan', () => {
  const planItem = (itemId: string, sequence: number, step: string) => {
    const payload = boundPayload(
      JSON.stringify({ plan: [{ step, status: 'inProgress' }] }),
      PROVIDER_FRAME_PAYLOAD_LIMITS
    )
    return item(itemId, sequence, {
      kind: 'status',
      text: 'Plan updated',
      providerFrame: {
        provider: 'codex',
        kind: 'notification:turn/plan/updated',
        payload
      }
    })
  }
  const prompt = message('prompt', 1, 'user', [{ type: 'text', text: 'Continue work.' }])
  const olderPlan = planItem('older-plan', 2, 'Stale older step')
  const truncatedPlan = planItem('truncated-plan', 3, `Huge step ${'x'.repeat(20_000)}`)
  expect(
    truncatedPlan.body.kind === 'status' && truncatedPlan.body.providerFrame?.payload.truncated
  ).toBe(true)
  const reply = message('reply', 5, 'assistant', [{ type: 'text', text: 'Working on it.' }])

  withJournal([prompt, olderPlan, truncatedPlan, reply], (db) => {
    const ids = handoff(db).items.map(({ itemId }) => itemId)
    expect(ids).toEqual(['prompt', 'reply'])
  })

  const newerPlan = planItem('newer-plan', 4, 'Intact newer step')
  withJournal([prompt, olderPlan, truncatedPlan, newerPlan, reply], (db) => {
    const ids = handoff(db).items.map(({ itemId }) => itemId)
    expect(ids).toEqual(['prompt', 'newer-plan', 'reply'])
  })
})
