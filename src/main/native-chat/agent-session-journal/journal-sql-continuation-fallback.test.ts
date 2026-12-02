import { expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { writeJournalDomainCurrentItem } from './journal-domain-current-item'
import { runJournalTransaction } from './database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import type { JournalContinuationBoundary } from './journal-reads'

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
