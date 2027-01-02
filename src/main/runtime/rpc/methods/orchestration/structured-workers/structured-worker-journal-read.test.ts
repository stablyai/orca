import { afterEach, describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  decodeWorkerOutputCursor,
  encodeWorkerOutputCursor
} from '../../../../orchestration/workers/transcripts/worker-output-cursor'
import { readStructuredWorkerJournal } from './orchestration-structured-worker-lifecycle'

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
    expect(initial.transcript.hasMore).toBe(false)
    expect(initial.warnings).toContain('Transcript response was clipped to the wire-size limit.')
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
    expect(next.transcript.hasMore).toBe(false)
  })

  it('reports hasMore across byte-budget continuation reads until the final page', async () => {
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
    state.items.push(
      ...Array.from({ length: 30 }, (_, index): AgentJournalRenderItem => ({
        itemId: `byte-${index}`,
        revision: 1,
        sequence: index,
        observedAt: index + 1,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: Array.from({ length: 6 }, () => ({
            type: 'text' as const,
            text: '界'.repeat(1_200)
          }))
        }
      }))
    )

    const seenIds: string[] = []
    let cursor: string | undefined = empty.cursor
    let pages = 0
    let hasMore = true
    while (hasMore) {
      const page = await readStructuredWorkerJournal({
        identity: IDENTITY,
        dispatchId: DISPATCH_ID,
        workerState: 'ready',
        liveness: 'live',
        agent: 'antigravity',
        cursor,
        limit: 40
      })
      seenIds.push(...page.transcript.messages.map((message) => message.id))
      cursor = page.cursor
      hasMore = Boolean(page.transcript.hasMore)
      pages++
      expect(pages).toBeLessThan(5)
    }

    expect(pages).toBeGreaterThanOrEqual(2)
    expect(seenIds).toEqual(Array.from({ length: 30 }, (_, index) => `byte-${index}`))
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
    expect(empty.transcript.hasMore).toBe(false)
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
    expect(resumed.transcript.hasMore).toBe(true)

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
    expect(rest.transcript.hasMore).toBe(false)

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
})
