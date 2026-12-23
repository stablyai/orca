import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { oversizedHistoryItem } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { boundStructuredJournalTail } from '../../../../orchestration/workers/archives/structured-worker-journal-archive'
import {
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../orchestration/workers/transcripts/worker-output-cursor'
import { readArchivedWorkerOutput } from '../worker/output/worker-archive-read'
import {
  readArchivedStructuredJournal,
  readStructuredWorkerJournal
} from './orchestration-structured-worker-lifecycle'

const SESSION_ID = 'session-tail-1'
const DISPATCH_ID = 'disp-tail-1'
const IDENTITY = {
  sessionId: SESSION_ID,
  processIncarnation: `structured:${SESSION_ID}`,
  paneKey: `structured-agent-session-${SESSION_ID}:11111111-1111-4111-a111-111111111111`
}

function journalMessage(
  index: number,
  text = `step-${index}`,
  revision = 1
): AgentJournalRenderItem {
  return {
    itemId: `i${index}`,
    revision,
    sequence: index,
    observedAt: index + 1,
    body: {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'text', text }]
    }
  }
}

function nativeMessage(index: number): NativeChatMessage {
  return {
    id: `m${index}`,
    role: 'assistant',
    timestamp: null,
    source: 'transcript',
    blocks: [{ type: 'text', text: `step-${index}` }]
  }
}

function messageTexts(messages: readonly NativeChatMessage[]): string[] {
  return messages.map((message) =>
    message.blocks[0]?.type === 'text' ? message.blocks[0].text : ''
  )
}

function installJournalHost(state: { items: AgentJournalRenderItem[]; hasOlder?: boolean }) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal read only uses conversation lookup and history tail page.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        getConversation: () =>
          agentSessionConversationView(
            agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: SESSION_ID }))
          )
      }
    },
    history: async () => ({
      ok: true,
      page: { items: state.items, hasOlder: state.hasOlder ?? false }
    })
  } as never)
}

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

describe('structured worker journal tailing and cursor continuation', () => {
  it('reports missing history, message limits and clipped text independently across reads', async () => {
    const capability = `dcap_${'A'.repeat(43)}`
    const state = {
      items: Array.from({ length: 59 }, (_, index) => journalMessage(index)),
      hasOlder: true
    }
    state.items.push(journalMessage(59, `${capability} ${'x'.repeat(1_500)}`))
    installJournalHost(state)
    const read = (cursor?: string) =>
      readStructuredWorkerJournal({
        identity: IDENTITY,
        dispatchId: DISPATCH_ID,
        workerState: 'ready',
        liveness: 'live',
        agent: 'antigravity',
        limit: 5_000,
        ...(cursor ? { cursor } : {})
      })

    const tail = await read()
    expect(tail.transcript.returnedMessageCount).toBe(50)
    expect(messageTexts(tail.transcript.messages).at(-1)).toContain('… (truncated)')
    expect(JSON.stringify(tail)).not.toContain(capability)
    expect(tail.contentComplete).toBe(false)
    expect(tail.clipping).toEqual(['journal_window', 'message_limit', 'transcript_payload'])

    const idle = await read(tail.cursor)
    expect(idle.transcript.messages).toEqual([])
    expect(idle.transcript.limited).toBe(true)
    expect(idle.contentComplete).toBe(false)
    expect(idle.clipping).toEqual(['journal_window'])

    state.items.push(journalMessage(60, capability))
    const redacted = await read(idle.cursor)
    expect(messageTexts(redacted.transcript.messages)).toEqual(['[dispatch capability redacted]'])
    expect(redacted.clipping).toEqual(['journal_window'])
  })

  function readLive(cursor?: string) {
    return readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      ...(cursor ? { cursor } : {})
    })
  }

  const clippedItems: AgentJournalRenderItem[] = [
    oversizedHistoryItem(journalMessage(1)),
    { ...journalMessage(1), shortened: true }
  ]

  it.each(clippedItems)('reports history loss across cursors for $body.kind', async (item) => {
    const status: AgentJournalRenderItem = {
      ...journalMessage(0),
      body: { kind: 'status', text: 'This part of the chat was too large to show.' }
    }
    const state = { items: [status] }
    installJournalHost(state)
    const start = await readLive()
    expect(start.contentComplete).toBe(true)
    state.items.push(item)
    const next = await readLive(start.cursor)
    const idle = await readLive(next.cursor)
    expect(next.transcript.returnedMessageCount).toBe(1)
    expect(idle.transcript.messages).toEqual([])
    for (const page of [next, idle]) {
      expect(page.contentComplete).toBe(false)
      expect(page.clipping).toEqual(['transcript_payload'])
      expect(page.transcript.limited).toBe(false)
    }
    expect(idle.cursor).toBe(next.cursor)
    state.items.push(journalMessage(2, 'x'.repeat(1_500)))
    expect((await readLive(idle.cursor)).clipping).toEqual(['transcript_payload'])
  })

  it.each(clippedItems)('reports saved $body.kind loss outside the archive page', (item) => {
    const saved = boundStructuredJournalTail([item, journalMessage(2)])
    expect(saved.warnings).toEqual([])
    const tail = readSaved(saved)
    expect(tail.clipping).toEqual(['message_limit', 'transcript_payload'])
    const idle = readSaved(saved, tail.cursor)
    expect(idle.clipping).toEqual(['transcript_payload'])
    expect(idle.contentComplete).toBe(false)
    expect(idle.transcript.limited).toBe(false)
    expect(idle.cursor).toBe(tail.cursor)
  })

  it('reports clipped text without claiming that a message was skipped', async () => {
    const state = { items: [journalMessage(0)] }
    installJournalHost(state)
    const start = await readLive()
    state.items.push(journalMessage(1, 'x'.repeat(1_500)))
    const next = await readLive(start.cursor)
    expect(next.transcript.returnedMessageCount).toBe(1)
    expect(next.contentComplete).toBe(false)
    expect(next.clipping).toEqual(['transcript_payload'])
    const idle = await readLive(next.cursor)
    expect(idle.transcript.messages).toEqual([])
    expect(idle.contentComplete).toBe(true)
  })

  it('returns the newest limit messages on a cursorless read and tails only new items on continuation', async () => {
    const state = { items: Array.from({ length: 85 }, (_, index) => journalMessage(index)) }
    installJournalHost(state)

    const initial = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity'
    })

    expect(messageTexts(initial.transcript.messages)).toEqual(
      Array.from({ length: 40 }, (_, offset) => `step-${45 + offset}`)
    )
    expect(initial.transcript.limited).toBe(true)
    expect(initial.contentComplete).toBe(false)
    expect(initial.clipping).toEqual(['message_limit'])
    expect(decodeWorkerOutputCursor(initial.cursor, DISPATCH_ID)).toMatchObject({
      source: 'transcript',
      position: 85
    })

    const idle = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: initial.cursor
    })
    expect(idle.transcript.messages).toEqual([])
    expect(idle.transcript.limited).toBe(false)
    expect(idle.contentComplete).toBe(true)
    expect(idle.clipping).toBeUndefined()

    state.items.push(journalMessage(85), journalMessage(86), journalMessage(87))
    const followUp = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: idle.cursor
    })

    expect(messageTexts(followUp.transcript.messages)).toEqual(['step-85', 'step-86', 'step-87'])
    expect(followUp.transcript.limited).toBe(false)
    expect(decodeWorkerOutputCursor(followUp.cursor, DISPATCH_ID)).toMatchObject({
      source: 'transcript',
      position: 88
    })
  })

  it('bounds an oversized cursorless tail newest-first while anchoring the cursor at EOF', async () => {
    const state = {
      items: Array.from({ length: 45 }, (_, index): AgentJournalRenderItem => ({
        itemId: `big-${index}`,
        revision: 1,
        sequence: index,
        observedAt: index + 1,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: Array.from({ length: 6 }, () => ({
            type: 'text' as const,
            text: index === 44 ? 'LATEST_RECOVERY' : '界'.repeat(1_200)
          }))
        }
      }))
    }
    installJournalHost(state)

    const initial = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      limit: 40
    })

    expect(initial.transcript.messages.length).toBeLessThan(40)
    expect(messageTexts(initial.transcript.messages).at(-1)).toBe('LATEST_RECOVERY')
    expect(initial.transcript.limited).toBe(true)
    expect(initial.warnings).toContain('Transcript response was clipped to the wire-size limit.')
    expect(initial.clipping).toEqual(['message_limit', 'transcript_payload'])
    expect(decodeWorkerOutputCursor(initial.cursor, DISPATCH_ID)).toMatchObject({ position: 45 })

    state.items.push(journalMessage(45, 'AFTER_RECOVERY'))
    const next = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: initial.cursor
    })
    expect(messageTexts(next.transcript.messages)).toEqual(['AFTER_RECOVERY'])
  })

  it('continues cleanly from an empty journal cursor and rejects out-of-range or slid cursors', async () => {
    const state: { items: AgentJournalRenderItem[]; hasOlder: boolean } = {
      items: [],
      hasOlder: false
    }
    installJournalHost(state)

    const empty = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity'
    })
    expect(empty.transcript.messages).toEqual([])
    expect(decodeWorkerOutputCursor(empty.cursor, DISPATCH_ID)).toMatchObject({ position: 0 })

    state.items.push(journalMessage(0), journalMessage(1), journalMessage(2))
    const resumed = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: empty.cursor,
      limit: 2
    })
    expect(messageTexts(resumed.transcript.messages)).toEqual(['step-0', 'step-1'])
    expect(resumed.transcript.limited).toBe(true)
    expect(resumed.clipping).toEqual(['message_limit'])

    const rest = await readStructuredWorkerJournal({
      identity: IDENTITY,
      dispatchId: DISPATCH_ID,
      workerState: 'ready',
      liveness: 'live',
      agent: 'antigravity',
      cursor: resumed.cursor,
      limit: 2
    })
    expect(messageTexts(rest.transcript.messages)).toEqual(['step-2'])
    expect(rest.transcript.limited).toBe(false)

    // Window slid before the empty-start cursor could resume -> must report source_changed.
    state.hasOlder = true
    await expect(
      readStructuredWorkerJournal({
        identity: IDENTITY,
        dispatchId: DISPATCH_ID,
        workerState: 'ready',
        liveness: 'live',
        agent: 'antigravity',
        cursor: empty.cursor
      })
    ).rejects.toMatchObject({ code: 'source_changed' })

    // Cursor position beyond current message count -> must report source_changed.
    state.hasOlder = false
    const pastEnd = encodeWorkerOutputCursor(DISPATCH_ID, 'transcript', rest.sourceIdentity, 99)
    await expect(
      readStructuredWorkerJournal({
        identity: IDENTITY,
        dispatchId: DISPATCH_ID,
        workerState: 'ready',
        liveness: 'live',
        agent: 'antigravity',
        cursor: pastEnd
      })
    ).rejects.toMatchObject({ code: 'source_changed' })
  })

  function readSaved(saved: ReturnType<typeof boundStructuredJournalTail>, cursor?: string) {
    return readArchivedStructuredJournal({
      dispatchId: DISPATCH_ID,
      workerState: 'settled',
      resourceId: 'res-1',
      createdAt: '2026-12-04T00:00:00Z',
      releaseState: 'released',
      archive: {
        version: 1,
        agent: 'antigravity',
        processIncarnation: IDENTITY.processIncarnation,
        ...saved
      },
      limit: 1,
      cursor
    })
  }

  it.each([
    ['Some transcript blocks were omitted from oversized messages.', true],
    ['Oversized tool input was clipped.', true],
    ['Deep tool input was clipped.', true],
    ['Oversized transcript metadata was clipped.', true],
    ['Oversized transcript text was clipped.', true],
    ['Local image paths were omitted from transcript output.', true],
    ['Some subagents were omitted from oversized spawn groups.', true],
    ['Background task output paths were omitted from transcript output.', true],
    ['Dispatch capability tokens were redacted from transcript output.', false],
    ['Transcript-backed message identifiers were made opaque.', false],
    [undefined, false],
    ['Oversized tool input was clipped. ', false],
    ['Transcript response was clipped to the wire-size limit.', false]
  ] as const)('recognizes the exact v1 archive warning "%s"', (warning, clipped) => {
    const saved = boundStructuredJournalTail([journalMessage(0, '… (truncated)')])
    saved.warnings = warning ? [warning] : []
    const tail = readSaved(saved)
    const idle = readSaved(saved, tail.cursor)
    expect(tail.transcript.messages).toEqual(saved.messages)
    expect(idle.transcript.messages).toEqual([])
    expect(idle.cursor).toBe(tail.cursor)
    for (const result of [tail, idle]) {
      expect(result.transcript.limited).toBe(false)
      expect(result.contentComplete).toBe(!clipped)
      expect(result.clipping ?? []).toEqual(clipped ? ['transcript_payload'] : [])
    }
  })

  it.each([
    'The structured session was already closed, so its journal could not be preserved.',
    "None of this conversation's 2 sessions could be read, so its journal could not be preserved.",
    'The latest session of this conversation was already closed, so its journal could not be preserved; earlier sessions were.',
    'The latest 12 sessions of this conversation were already closed, so their journals could not be preserved; earlier sessions were.'
  ])('reports lost v1 session history at EOF: %s', (warning) => {
    const saved = { messages: [], limited: false, warnings: [warning] }
    const tail = readSaved(saved)
    const idle = readSaved(saved, tail.cursor)
    expect(idle.cursor).toBe(tail.cursor)
    for (const result of [tail, idle]) {
      expect(result.transcript.limited).toBe(false)
      expect(result.contentComplete).toBe(false)
      expect(result.clipping).toEqual(['journal_unavailable'])
    }
  })

  it('reports multiple saved losses once and preserves them at the end of the archive', () => {
    const saved = boundStructuredJournalTail([
      journalMessage(0, 'x'.repeat(1_500)),
      { ...journalMessage(1), itemId: 'i'.repeat(600) }
    ])
    expect(saved.warnings).toEqual([
      'Oversized transcript metadata was clipped.',
      'Oversized transcript text was clipped.'
    ])
    saved.limited = true
    const tail = readSaved(saved)
    expect(tail.clipping).toEqual(['archive_message_limit', 'message_limit', 'transcript_payload'])
    const idle = readSaved(saved, tail.cursor)
    expect(idle.transcript.messages).toEqual([])
    expect(idle.contentComplete).toBe(false)
    expect(idle.transcript.limited).toBe(true)
    expect(idle.clipping).toEqual(['archive_message_limit', 'transcript_payload'])
  })

  it('tails archived structured journals and frozen transcript snapshots on cursorless reads', async () => {
    const messages = Array.from({ length: 60 }, (_, index) => nativeMessage(index))

    const structuredArchive = readArchivedStructuredJournal({
      dispatchId: DISPATCH_ID,
      workerState: 'settled',
      resourceId: 'res-1',
      createdAt: '2026-12-04T00:00:00Z',
      releaseState: 'released',
      archive: {
        version: 1,
        agent: 'antigravity',
        processIncarnation: IDENTITY.processIncarnation,
        messages,
        limited: false,
        warnings: []
      },
      limit: 10
    })

    expect(messageTexts(structuredArchive.transcript.messages)).toEqual(
      Array.from({ length: 10 }, (_, offset) => `step-${50 + offset}`)
    )
    expect(structuredArchive.transcript.limited).toBe(true)
    expect(structuredArchive.contentComplete).toBe(false)
    expect(structuredArchive.clipping).toEqual(['message_limit'])
    expect(decodeWorkerOutputCursor(structuredArchive.cursor, DISPATCH_ID)).toMatchObject({
      position: 60
    })
    expect(() =>
      readArchivedStructuredJournal({
        dispatchId: DISPATCH_ID,
        workerState: 'settled',
        resourceId: 'res-1',
        createdAt: '2026-12-04T00:00:00Z',
        releaseState: 'released',
        archive: {
          version: 1,
          agent: 'antigravity',
          processIncarnation: IDENTITY.processIncarnation,
          messages,
          limited: false,
          warnings: []
        },
        cursor: encodeWorkerOutputCursor(
          DISPATCH_ID,
          'transcript',
          structuredArchive.sourceIdentity,
          61
        )
      })
    ).toThrow(/source changed/i)

    const frozen = await readArchivedWorkerOutput({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readArchivedWorkerOutput only reads getWorkerTerminalArchive here.
      db: {
        getWorkerTerminalArchive: () => ({
          dispatch_id: DISPATCH_ID,
          kind: 'transcript_pin',
          created_at: '2026-12-04T00:00:00Z',
          content: JSON.stringify({
            version: 1,
            agent: 'claude',
            processIncarnation: 'pty:1',
            messages,
            limited: false,
            warnings: []
          })
        })
      } as never,
      dispatchId: DISPATCH_ID,
      workerState: 'settled',
      resource: { id: 'res-2', terminal_handle: 'term-1', release_state: 'released' },
      limit: 10
    })

    expect(frozen.source).toBe('transcript')
    if (frozen.source !== 'transcript') {
      throw new Error('expected transcript result')
    }
    expect(messageTexts(frozen.transcript.messages)).toEqual(
      Array.from({ length: 10 }, (_, offset) => `step-${50 + offset}`)
    )
    expect(frozen.transcript.limited).toBe(true)
    expect(frozen.contentComplete).toBe(false)
    expect(frozen.clipping).toEqual(['message_limit'])
    expect(decodeWorkerOutputCursor(frozen.cursor, DISPATCH_ID)).toMatchObject({ position: 60 })
  })
})
