import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_SESSION_FAILURE_COPY } from '../../../../shared/agent-session/failures/agent-session-failure-copy'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AgentSessionJournal } from '../../../native-chat/agent-session-journal/journal-store'
import { readJournalStoredItem } from '../../../native-chat/agent-session-journal/journal-stored-output-rows'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { createDeferredStructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import Database from '../../../sqlite/sync-database'
import type { JournalStepOutcome } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import { openAntigravityChat } from './acp-antigravity-chat-open.test-support'
import { acpSessionNotRestoredItem } from './acp-session-reopen-failure'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

const SESSION_LOSS_KINDS: readonly string[] = [
  'sessionNotRestored',
  'sessionRestoredWithHistory',
  'sessionBackendChanged',
  'sessionReplacedForMcpServers'
]

/** The id of the loss row a start on `providerSessionId` writes for one lost key. */
function lossRowId(providerSessionId: string, lostKey: string): string {
  return agentJournalItemKey(
    createLegacyProviderTimelineIdentityScheme({ agent: 'antigravity', sessionId: 'chat-1' }).item({
      namespace: providerSessionId,
      key: { source: 'provider', value: acpSessionNotRestoredItem(lostKey) },
      family: 'item',
      thread: providerSessionId
    })
  )
}

describe('the start warnings an Antigravity chat writes', () => {
  /** Runs each start through the real handshake into one real journal, recording how the journal
   *  resolved each loss row it was sent, then lists every stored session-loss notice straight from
   *  its database, hidden or not. */
  async function startWarnings(starts: readonly Parameters<typeof openAntigravityChat>[0][]) {
    const stateDirectory = await mkdtemp(join(tmpdir(), 'orca-start-warning-'))
    folders.push(stateDirectory)
    const opened: {
      reason?: string
      methods: (string | undefined)[]
      losses: { itemId: string; outcome: JournalStepOutcome | undefined }[]
    }[] = []
    const database = await openTestAgentSessionDatabase(stateDirectory)
    try {
      const journal = await AgentSessionJournal.open({
        database,
        identity: {
          sessionId: 'chat-1',
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'antigravity',
          providerHandle: { transport: 'acp', agent: 'antigravity', nativeId: 'earlier-session' }
        }
      })
      try {
        const events = createDeferredStructuredAgentSessionEventSink({
          sessionId: 'chat-1',
          logger: { warn: () => {}, error: () => {} }
        })
        events.bind({ journal, fence: 1, publish: () => {} })
        const timeline = providerTimelineSink(events.sink)!
        for (const start of starts) {
          const losses: { itemId: string; outcome: JournalStepOutcome | undefined }[] = []
          const chat = await openAntigravityChat({
            ...start,
            sink: {
              ...timeline,
              tryAppendTransition: (transition) => {
                const sent = transition.steps.flatMap((step, index) =>
                  step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
                    ? [{ index, itemId: agentJournalItemKey(step.resolution.identity) }]
                    : []
                )
                return timeline.tryAppendTransition(
                  sent.length === 0
                    ? transition
                    : {
                        ...transition,
                        onResolved: (outcomes, committed) => {
                          for (const { index, itemId } of sent) {
                            losses.push({ itemId, outcome: outcomes[index] })
                          }
                          transition.onResolved?.(outcomes, committed)
                        }
                      }
                )
              }
            }
          })
          // A failed write leaves the sink failed; every start must land all it wrote.
          expect(await events.drained()).toEqual({ ok: true })
          opened.push({
            reason: chat.link?.replaces?.reason,
            methods: chat.frames.map(({ method }) => method),
            losses
          })
        }
      } finally {
        await journal.close()
      }
    } finally {
      await closeTestAgentSessionDatabase(stateDirectory)
    }
    const db = new Database(join(stateDirectory, 'agent-session-domain.db'), { readonly: true })
    try {
      const notices = db
        .prepare(`SELECT item_id, epoch, hidden, payload_json FROM journal_items
          WHERE session_id='chat-1' AND kind='status' ORDER BY item_id`)
        .all()
        .flatMap((row) => {
          const { body, revision } = readJournalStoredItem(
            db,
            ['chat-1', String(row.epoch)],
            row.payload_json
          )
          return body.kind === 'status' && SESSION_LOSS_KINDS.includes(body.failure?.kind ?? '')
            ? [
                {
                  itemId: row.item_id,
                  revision,
                  hidden: row.hidden,
                  text: body.text,
                  kind: body.failure?.kind
                }
              ]
            : []
        })
      return { opened, notices }
    } finally {
      db.close()
    }
  }

  const restoredWithHistory = agentSessionFailureWords(
    agentSessionFailureFact('sessionRestoredWithHistory'),
    { surface: 'row', agentName: 'Antigravity' }
  ).text

  it('says a stale-MCP replacement happened on purpose, before any reopen', async () => {
    const { opened, notices } = await startWarnings([
      {
        cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}',
        botScopedMcp: true,
        mcpServers: [{ name: 'correspondence_a1b2c3d4', command: 'node', args: [], env: [] }]
      }
    ])
    expect(opened).toEqual([
      {
        reason: 'mcp-servers-changed',
        methods: expect.not.arrayContaining(['session/resume']),
        losses: [
          {
            itemId: lossRowId('replacement-session', 'earlier-key'),
            outcome: { kind: 'committed', wrote: true }
          }
        ]
      }
    ])
    expect(notices).toEqual([
      {
        itemId: lossRowId('replacement-session', 'earlier-key'),
        revision: 1,
        hidden: 0,
        text: AGENT_SESSION_FAILURE_COPY.sessionReplacedForMcpServers,
        kind: 'sessionReplacedForMcpServers'
      }
    ])
  })

  it('keeps the restored-with-history words for a reopen that really failed', async () => {
    const { opened, notices } = await startWarnings([{ resumeFails: true }])
    expect(opened).toEqual([
      {
        reason: 'restore-failed-catch-up',
        methods: expect.arrayContaining(['session/resume']),
        losses: [
          {
            itemId: lossRowId('replacement-session', 'earlier-key'),
            outcome: { kind: 'committed', wrote: true }
          }
        ]
      }
    ])
    expect(notices).toEqual([
      {
        itemId: lossRowId('replacement-session', 'earlier-key'),
        revision: 1,
        hidden: 0,
        text: restoredWithHistory,
        kind: 'sessionRestoredWithHistory'
      }
    ])
  })

  // A successful resume still owes rows for losses earlier starts recorded but never wrote.
  it('writes each owed loss row once, with its own kind, when a later resume succeeds', async () => {
    const resumed = {
      modelOffered: true,
      lossKeys: [
        { key: 'mcp-key', reason: 'mcp-servers-changed' },
        { key: 'catch-up-key', reason: 'restore-failed-catch-up' }
      ]
    }
    // The second start re-emits the same owed rows, as every start after a restart does.
    const { opened, notices } = await startWarnings([resumed, resumed])
    for (const start of opened) {
      expect(start.reason).toBeUndefined()
      expect(start.methods).toContain('session/resume')
      expect(start.methods).not.toContain('session/new')
    }
    const owed = [
      lossRowId('earlier-session', 'mcp-key'),
      lossRowId('earlier-session', 'catch-up-key')
    ]
    // The first start writes both rows; the second sends both again and the journal drops them.
    expect(opened.map(({ losses }) => losses)).toEqual([
      owed.map((itemId) => ({ itemId, outcome: { kind: 'committed', wrote: true } })),
      owed.map((itemId) => ({ itemId, outcome: { kind: 'dropped' } }))
    ])
    expect(notices).toEqual(
      [
        {
          itemId: lossRowId('earlier-session', 'mcp-key'),
          revision: 1,
          hidden: 0,
          text: AGENT_SESSION_FAILURE_COPY.sessionReplacedForMcpServers,
          kind: 'sessionReplacedForMcpServers'
        },
        {
          itemId: lossRowId('earlier-session', 'catch-up-key'),
          revision: 1,
          hidden: 0,
          text: restoredWithHistory,
          kind: 'sessionRestoredWithHistory'
        }
      ].sort((a, b) => (a.itemId < b.itemId ? -1 : 1))
    )
  })
})
