import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { toolCallInput } from '../../../../../acp/timeline/acp-tool-call-body'
import {
  boundInlineText,
  boundLegacyImportBody,
  boundRunningToolOutput,
  boundToolInput,
  isBoundedToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  journalPayload
} from '../../../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { oversizedHistoryItem } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import { shortenedAgentJournalItem } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-item-wire-form'
import { boundStructuredJournalTail } from '../../../../orchestration/workers/archives/structured-worker-journal-archive'
import {
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../orchestration/workers/transcripts/worker-output-cursor'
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

  const output = journalPayload('x'.repeat(1_000))
  const actions: AgentJournalRenderItem[] = [
    {
      ...journalMessage(1),
      body: { kind: 'tool-call', name: 'Read', input: {}, state: 'completed', output }
    },
    { ...journalMessage(1), body: { kind: 'diff', path: 'file.ts', patch: output } }
  ]

  it.each(actions)('keeps an intact $body.kind result complete', async (item) => {
    installJournalHost({ items: [item] })
    for (const page of [await readLive(), readSaved(boundStructuredJournalTail([item]))]) {
      expect(page.contentComplete).toBe(true)
      expect(page.clipping).toBeUndefined()
    }
  })

  const tool = { kind: 'tool-call', name: 'Read', input: {}, state: 'running' } as const
  const rawInput = { content: 'x'.repeat(20_000) }
  const preview = toolCallInput(rawInput, true, 'running', undefined)
  const marked = boundInlineText(rawInput.content, { inlineHeadBytes: 32 }).text
  const resolution = {
    state: 'cancelled',
    resolvedBy: null,
    resolvedAt: null,
    selectedOptionId: null
  } as const
  const inlineLoss: AgentJournalRenderItem['body'][] = [
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: marked }] },
    { kind: 'message', role: 'system', blocks: [{ type: 'text', text: 'head\n… (100 bytes)' }] },
    { kind: 'message', role: 'user', blocks: [{ type: 'tool-result', output: marked }] },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'subagent-group',
          groupId: 'g',
          agents: [{ id: 'a', state: 'failed', label: marked }]
        }
      ]
    },
    { kind: 'approval', title: 'Allow?', detail: marked, options: [], resolution },
    { kind: 'approval', title: marked, detail: null, options: [], resolution },
    { kind: 'question', question: marked, options: [], resolution },
    { kind: 'question', question: 'Choose', options: [{ id: 'a', label: marked }], resolution }
  ]
  const missing = { ...output, head: '', truncated: true }
  const sourceLoss: AgentJournalRenderItem[] = [
    ...inlineLoss.map((body) => ({ ...journalMessage(0), body })),
    {
      ...journalMessage(0),
      body: {
        ...tool,
        state: 'completed',
        input: toolCallInput(undefined, false, 'completed', { body: { ...tool, input: preview } })
      }
    },
    {
      ...journalMessage(0),
      body: { ...tool, input: toolCallInput(1n, true, 'running', undefined) }
    },
    {
      ...journalMessage(0),
      body: { ...tool, state: 'failed', endedAs: 'interrupted', input: preview }
    },
    {
      ...journalMessage(0),
      body: boundLegacyImportBody(
        {
          kind: 'message',
          role: 'assistant',
          blocks: [
            { type: 'text', text: 'Read' },
            { type: 'tool-call', name: 'Read', input: rawInput }
          ]
        },
        JOURNAL_RUNNING_PREVIEW_LIMITS
      )
    },
    shortenedAgentJournalItem(
      { ...journalMessage(0), body: { ...tool, input: 'x'.repeat(1_000) } },
      512
    )!,
    { ...journalMessage(0), body: { ...tool, state: 'completed', output: missing } },
    { ...journalMessage(0), body: { kind: 'diff', path: 'file.ts', patch: missing } },
    {
      ...journalMessage(0),
      body: boundRunningToolOutput({ ...tool, output: journalPayload('x'.repeat(20_000)) })
    }
  ]

  it.each(sourceLoss)(
    'retains source loss without a full output link ($body.kind, %#)',
    async (item) => {
      installJournalHost({ items: [item] })
      const tail = await readLive()
      const idle = await readLive(tail.cursor)
      expect(tail.transcript.returnedMessageCount).toBe(1)
      expect(idle.transcript.messages).toEqual([])
      expect(idle.cursor).toBe(tail.cursor)
      expect(idle.transcript.limited).toBe(false)
      for (const page of [tail, idle]) {
        expect(page.contentComplete).toBe(false)
        expect(page.clipping).toEqual(['transcript_payload'])
      }
    }
  )

  it('clears page-only clipping when a completed call restores its whole input', async () => {
    const input = toolCallInput(rawInput, false, 'completed', { body: { ...tool, input: preview } })
    expect(input).toEqual(rawInput)
    installJournalHost({
      items: [{ ...journalMessage(0), body: { ...tool, state: 'completed', input } }]
    })
    const tail = await readLive()
    expect(tail.clipping).toEqual(['transcript_payload'])
    const idle = await readLive(tail.cursor)
    expect(idle.transcript.messages).toEqual([])
    expect(idle.contentComplete).toBe(true)
    expect(idle.clipping).toBeUndefined()
  })

  it('keeps a completed four-field input that cannot be a JSON preview intact', async () => {
    const input = { truncated: true, head: 'hello world', byteLength: 12, digest: 'a'.repeat(64) }
    expect(Buffer.byteLength(JSON.stringify(input))).toBe(131)
    installJournalHost({
      items: [{ ...journalMessage(0), body: { ...tool, state: 'completed', input } }]
    })
    const tail = await readLive()
    const idle = await readLive(tail.cursor)
    expect(idle.transcript.messages).toEqual([])
    for (const page of [tail, idle]) {
      expect(page.contentComplete).toBe(true)
      expect(page.clipping).toBeUndefined()
    }
  })

  it('reports only visible clipping after removing a saved prompt reminder', async () => {
    const reminder = boundInlineText(`<system-reminder>${rawInput.content}`, {
      inlineHeadBytes: 32
    }).text
    for (const text of ['actual prompt', marked]) {
      const blocks = [{ type: 'text', text } as const]
      const item: AgentJournalRenderItem = {
        ...journalMessage(0),
        itemId: 'legacy:claude:session:prompt',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: reminder }, ...blocks]
        }
      }
      installJournalHost({ items: [item] })
      const tail = await readLive()
      expect(tail.transcript.messages[0].blocks).toEqual(blocks)
      const idle = await readLive(tail.cursor)
      expect(idle.transcript.messages).toEqual([])
      for (const page of [tail, idle]) {
        expect(page.contentComplete).toBe(text !== marked)
        expect(page.clipping).toEqual(text === marked ? ['transcript_payload'] : undefined)
      }
    }
  })

  it.each([0, 1, 2])(
    'retains a standalone truncation marker %i bytes after a saved reminder',
    async (gap) => {
      const close = '</system-reminder>'
      const end = JOURNAL_RUNNING_PREVIEW_LIMITS.inlineHeadBytes - gap - close.length
      const text = `${'<system-reminder>'.padEnd(end, 'r')}${close}\n\nreal user request`
      const body = boundLegacyImportBody(
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
        JOURNAL_RUNNING_PREVIEW_LIMITS
      )
      installJournalHost({
        items: [{ ...journalMessage(0), itemId: 'legacy:claude:session:prompt', body }]
      })
      const tail = await readLive()
      expect(tail.transcript.messages[0].blocks).toEqual([
        { type: 'text', text: expect.stringMatching(/^\[Orca: output truncated .*\]$/) }
      ])
      const idle = await readLive(tail.cursor)
      expect(idle.transcript.messages).toEqual([])
      expect(idle.cursor).toBe(tail.cursor)
      for (const page of [tail, idle]) {
        expect(page.contentComplete).toBe(false)
        expect(page.clipping).toEqual(['transcript_payload'])
      }
    }
  )

  it('recognizes writer previews across JSON and UTF-8 boundaries', () => {
    for (const value of [{ text: '界' }, ['a'], '😀', 'hello world', -12.34, true, false, null]) {
      const size = Buffer.byteLength(JSON.stringify(value))
      for (let inlineHeadBytes = 0; inlineHeadBytes < size; inlineHeadBytes++) {
        expect(isBoundedToolInput(boundToolInput(value, { inlineHeadBytes }))).toBe(true)
      }
    }
  })

  it('does not mistake ordinary tool input for a journal preview', async () => {
    const data = { truncated: true, head: 'hello', byteLength: 5, digest: 'a'.repeat(64) }
    const sentinel = { ...journalPayload(''), truncated: true }
    const nested = boundToolInput(rawInput, { inlineHeadBytes: 32 })
    const inputs = [
      { ...sentinel, head: 'ordinary' },
      { ...sentinel, head: '[unserializable input]', digest: data.digest },
      { nested },
      [nested],
      { ...data, head: 'not json', byteLength: 20014 },
      { truncated: true },
      data,
      { ...data, head: 'ééé', byteLength: 6 },
      { ...data, byteLength: 8.5 },
      { ...data, truncated: false, byteLength: 8 },
      { ...data, byteLength: 8, digest: 'bad' },
      { ...data, byteLength: 8, extra: 'field' }
    ]
    installJournalHost({
      items: inputs.map((input, i) => ({ ...journalMessage(i), body: { ...tool, input } }))
    })
    const page = await readLive()
    expect(page.contentComplete).toBe(true)
    expect(page.clipping).toBeUndefined()
  })

  it('ignores quoted markers, ordinary prose and pending prompts', async () => {
    const bodies: AgentJournalRenderItem['body'][] = [
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: marked }] },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `${marked} quoted` }] },
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'tool-result', output: 'output truncated' }]
      },
      {
        kind: 'question',
        question: marked,
        options: [],
        resolution: { ...resolution, state: 'pending' }
      }
    ]
    installJournalHost({ items: bodies.map((body, i) => ({ ...journalMessage(i), body })) })
    const page = await readLive()
    expect(page.transcript.returnedMessageCount).toBe(3)
    expect(page.contentComplete).toBe(true)
    expect(page.clipping).toBeUndefined()
  })

  it('ignores shortened rows that produce no transcript message', async () => {
    const body = { kind: 'status', text: 'Syncing', presentation: 'history-catch-up' } as const
    installJournalHost({ items: [{ ...journalMessage(0), body, shortened: true }] })
    const page = await readLive()
    expect(page.transcript.messages).toEqual([])
    expect(page.contentComplete).toBe(true)
    expect(page.clipping).toBeUndefined()
  })

  const clippedItems: AgentJournalRenderItem[] = [
    oversizedHistoryItem(journalMessage(1)),
    { ...journalMessage(1), shortened: true },
    // Fit the history head below the worker's own text limit so only source loss is visible.
    ...actions.map((item) => shortenedAgentJournalItem(item, 512)!)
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
    expect(idle.clipping).toBeUndefined()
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
    expect(resumed.contentComplete).toBe(false)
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
})
