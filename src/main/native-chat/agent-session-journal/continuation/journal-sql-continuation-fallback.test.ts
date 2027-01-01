import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { buildAgentSessionHandoffContext } from '#shared/native-chat/transcript/agent-session-handoff-context'
import { projectStructuredAgentSessionMessages } from '#shared/agent-session/view/structured-agent-session-message-projection'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { runJournalTransaction } from '../database/journal-database'
import { readJournalDomainContinuation } from './journal-sql-continuation-context'
import type { JournalContinuationBoundary } from '../journal-reads'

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

it('hands over a message that failed after /clear as unsent, and none from before it', () => {
  const say = (id: string, sequence: number) =>
    message(`orca:${id}`, sequence, 'user', [{ type: 'text', text: `Text of ${id}.` }])
  const clear = item('clear', 2, {
    kind: 'status',
    text: 'Cleared context',
    contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 2 }
  })
  const sends = [say('failed-before', 1), say('failed-after', 4)]
  withJournal([sends[0], clear, say('delivered', 3), sends[1]], (db) => {
    const insert = db.prepare(`INSERT INTO journal_submission_attempts(
      session_id,epoch,message_id,item_id,attempt_sequence,attempt_index,current,ordinal,submitted_at,
      dispatch_state,fingerprint,payload_json,dispatch_fence
    ) VALUES(?,?,?,?,1,0,1,?,?,'rejected',?,?,1)`)
    for (const { itemId, sequence } of sends) {
      const clientMessageId = itemId.slice('orca:'.length)
      const submission = {
        clientMessageId,
        dispatchState: 'rejected',
        payloadFingerprint: clientMessageId,
        submittedAt: sequence,
        resolvedAt: sequence
      }
      insert.run(
        target.sessionId,
        target.epoch,
        clientMessageId,
        itemId,
        sequence,
        sequence,
        clientMessageId,
        JSON.stringify(submission)
      )
    }
    for (const context of [handoff(db), read(db)]) {
      expect(context.submissions.map((sent) => sent.clientMessageId)).toEqual(['failed-after'])
      const text = buildAgentSessionHandoffContext(
        projectStructuredAgentSessionMessages(context.items, [], context.submissions)
      )
      expect(text).toContain('[user] Text of delivered.')
      expect(text).toContain('[user unsent] Text of failed-after.')
      expect(text).not.toContain('failed-before')
    }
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

it('recovers only the visible, current exchange before a long tool tail', () => {
  const first = message('first', 1, 'user', [{ type: 'text', text: 'Inspect.' }])
  const evidence = { ...toolTail(2, 1)[0]!, itemId: 'evidence' }
  const proposal = message('proposal', 3, 'assistant', [{ type: 'text', text: 'Keep it.' }])
  const decision = message('decision', 4, 'user', [{ type: 'text', text: 'Yes.' }])
  // The oldest of 256 rows is the proposal, the confirmation, or a later tool.
  for (const count of [253, 254, 270, 600]) {
    const checks = toolTail(5, count).flatMap((tool, i) => {
      const row = { ...tool, sequence: 5 + 2 * i }
      const note = [{ type: 'text' as const, text: 'Next check.' }]
      if (count !== 600) {
        return [row]
      }
      return [row, message(`note-${i}`, row.sequence + 1, 'assistant', note)]
    })
    const latest = message('latest', 1205, 'user', [{ type: 'text', text: 'Go on.' }])
    withJournal([first, evidence, proposal, decision, ...checks, latest], (db) => {
      const ids = () => {
        const context = read(db, {
          ...fence,
          maxReplyBytes: 128 * 1024,
          maxScanRows: 256,
          excludeStatus: true,
          fillEarlierMessages: true
        })
        expect(Buffer.byteLength(JSON.stringify(context.items))).toBeLessThanOrEqual(128 * 1024)
        return context.items.map(({ itemId }) => itemId)
      }
      expect(ids().slice(0, 4)).toEqual(['first', 'evidence', 'proposal', 'decision'])
      if (count === 600) {
        db.prepare("UPDATE journal_items SET revision=2 WHERE item_id='proposal'").run()
      } else {
        db.prepare("UPDATE journal_items SET owner_fence=2 WHERE item_id='evidence'").run()
      }
      expect(ids()).not.toContain('evidence')
    })
  }
})

it('keeps an agreement made before a long run of tool calls, when the hand-over asks for it', () => {
  const pairs = Array.from({ length: 10 }, (_, index) => [
    message(`ask-${index}`, 2 * index + 1, 'user', [{ type: 'text', text: `Question ${index}` }]),
    message(`answer-${index}`, 2 * index + 2, 'assistant', [
      {
        type: 'text',
        text: index === 4 ? 'DECISION: keep the old schema.' : 'Answer. '.repeat(200)
      }
    ])
  ]).flat()
  const newest = [
    message('newest-ask', 321, 'user', [{ type: 'text', text: 'Run the checks.' }]),
    message('newest-answer', 322, 'assistant', [{ type: 'text', text: 'All passed.' }])
  ]
  const boundary = { ...fence, maxReplyBytes: 128 * 1024, maxScanRows: 256 }
  // Small tool rows leave bytes to spare; larger ones would use up the whole reply.
  for (const outputBytes of [2, 2_000, 30_000]) {
    withJournal([...pairs, ...toolTail(21, 300, outputBytes), ...newest], (db) => {
      const { items } = read(db, { ...boundary, excludeStatus: true, fillEarlierMessages: true })
      const ids = items.map(({ itemId }) => itemId)
      expect(ids.filter((id) => !id.startsWith('tool-'))).toEqual(
        [...pairs, ...newest].map(({ itemId }) => itemId)
      )
      expect(ids).toEqual(expect.arrayContaining(['tool-296', 'tool-297', 'tool-298', 'tool-299']))
      expect(Buffer.byteLength(JSON.stringify(items))).toBeLessThanOrEqual(128 * 1024)
      // Other readers of the bounded tail are not charged for it.
      expect(handoff(db).items.some(({ itemId }) => itemId === 'answer-4')).toBe(false)
    })
  }
  // Many short replies between the tool calls must not push the decision out either.
  const first = message('first-ask', 1, 'user', [{ type: 'text', text: 'Start.' }])
  const decision = message('decision', 2, 'user', [{ type: 'text', text: 'Keep the old schema.' }])
  const narrated = toolTail(3, 600).flatMap((tool, index) => [
    { ...tool, sequence: 2 * index + 3 },
    message(`note-${index}`, 2 * index + 4, 'assistant', [{ type: 'text', text: 'Next check.' }])
  ])
  const latest = message('latest-ask', 1203, 'user', [{ type: 'text', text: 'Go on.' }])
  withJournal([first, decision, ...narrated, latest], (db) => {
    const { items } = read(db, { ...boundary, excludeStatus: true, fillEarlierMessages: true })
    expect(items.some(({ itemId }) => itemId === 'decision')).toBe(true)
  })
  // Nor may the replies between the tool calls push out the newest results.
  const turns = toolTail(0, 240, 300).flatMap((tool, index) => {
    const turn = Math.floor(index / 3)
    const start = 5 * turn + 1
    const row = { ...tool, sequence: start + 1 + (index % 3) }
    if (index % 3 === 0) {
      return [message(`ask-${turn}`, start, 'user', [{ type: 'text', text: 'Go on.' }]), row]
    }
    const answer = [{ type: 'text' as const, text: 'a'.repeat(4096) }]
    return index % 3 === 1 ? [row] : [row, message(`reply-${turn}`, start + 4, 'assistant', answer)]
  })
  withJournal(turns, (db) => {
    const { items } = read(db, { ...boundary, excludeStatus: true, fillEarlierMessages: true })
    const newestTools = Array.from({ length: 20 }, (_, index) => `tool-${220 + index}`)
    expect(items.map(({ itemId }) => itemId)).toEqual(expect.arrayContaining(newestTools))
  })
})
