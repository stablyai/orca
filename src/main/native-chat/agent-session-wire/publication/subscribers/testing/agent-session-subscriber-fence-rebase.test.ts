import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { publishAttachedChild } from '../../../acquisition/structured-agent-session-attach-publish'
import type { StructuredAgentSessionAttachContext } from '../../../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionObservedWork } from '../../../observations/structured-agent-session-observed-work'
import { readAgentSessionHistory } from '../../history/agent-session-history-page'
import { AgentSessionSubscribers } from '../structured-agent-session-subscribers'
import {
  fixture,
  journals,
  SESSION
} from './structured-agent-session-subscriber-contract.test-fixture'

function makePublishedWork(working: boolean): StructuredAgentSessionObservedWork {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for the published work fields read during catch-up.
  return {
    publishedLatestTurn: (turn) => turn,
    actionablePromptIds: () => [],
    actionablePrompts: () => [],
    working: () => working,
    viewKey: () => `view:${working}`,
    workViewKey: () => `work:${working}`,
    publishedSubmission: (submission) => submission,
    restatedSubmissions: () => [],
    requestProjection: () => ({ identity: '', marker: { version: 0, items: [] }, items: [] })
  } as unknown as StructuredAgentSessionObservedWork
}

describe('subscriber fence rebase on same-epoch attach', () => {
  it('catches up with a batch instead of snapshotting, preserving earlier loaded rows and restating work', async () => {
    const journal = await journals.open({
      identity: {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle('thread-1')
      },
      stateDirectory: join(fixture.root, SESSION)
    })

    for (let index = 0; index < 80; index++) {
      const body =
        index >= 70
          ? { kind: 'turn' as const, turnId: `turn-${index}`, state: 'completed' as const }
          : {
              kind: 'message' as const,
              role: 'user' as const,
              blocks: [{ type: 'text' as const, text: `row-${index}` }]
            }
      await journal.appendItem(
        { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: index },
        body,
        { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }

    let currentWork = makePublishedWork(false)
    const subscribers = new AgentSessionSubscribers({
      readSessionJournal: () => journal,
      readWorkFrame: async (_sessionId, _journal, read) => {
        const result = await read(undefined)
        return { work: currentWork, value: result.value, current: () => true }
      }
    })

    let clientState: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
    const eventsAfterOpen: AgentSessionSubscribeEvent[] = []
    let opened = false
    const close = subscribers.open({
      id: 'sub-1',
      sessionId: SESSION,
      journal,
      fence: 1,
      showsPromptSuggestions: true,
      emit: (event) => {
        if (opened) {
          eventsAfterOpen.push(event)
        }
        clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
      }
    })

    try {
      await vi.waitFor(() => {
        expect(clientState.status).toBe('ready')
        expect(clientState.items).toHaveLength(75)
        expect(clientState.hasOlder).toBe(true)
        expect(clientState.fence).toBe(1)
      })
      opened = true

      const oldestLoaded = clientState.items[0]!
      const requestedCursor = { epoch: clientState.epoch!, sequence: oldestLoaded.sequence }
      const older = await readAgentSessionHistory(journal, {
        sessionId: SESSION,
        direction: 'before',
        cursor: requestedCursor,
        limit: 20
      })
      expect(older.ok).toBe(true)
      if (!older.ok) {
        return
      }
      clientState = reduceStructuredAgentSession(clientState, {
        type: 'older-page',
        page: older.page,
        requestedCursor
      })
      expect(clientState.items).toHaveLength(80)
      expect(clientState.items[0]?.itemId).toBe('codex:thread-1:turn-1:0')

      await journal.appendItem(
        { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 80 },
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'sent-after-idle' }] },
        { fence: 2, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      currentWork = makePublishedWork(true)

      const eventSink = {
        exitObservation: {
          observed: () => Promise.resolve(null),
          settle: () => {}
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for publishAttachedChild.
      const context = {
        deps: { adapter: {} },
        runtimeState: {
          adoptEventSink: () => {},
          startFlights: {
            takeLost: () => false,
            published: () => {},
            takeExit: () => undefined
          },
          startupAttempts: { published: () => {} }
        },
        sessions: new Map([[SESSION, { journal }]]),
        subscribers,
        publishStatus: () => {}
      } as unknown as StructuredAgentSessionAttachContext

      await publishAttachedChild(
        context,
        SESSION,
        { journal, unconfirmedClientMessageIds: [] },
        {
          bound: {
            acquisitionGeneration: 'gen-2',
            owner: 'acquired',
            fence: 2,
            journal,
            current: null,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow sink double for publishAttachedChild.
            eventSink: eventSink as never
          },
          attempt: {
            candidate: null,
            committed: false,
            startup: null,
            bound: null,
            rewind: null
          },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow sink double for publishAttachedChild.
          attemptSink: eventSink as never,
          fenceBefore: 1,
          startedFor: undefined,
          recordOutcome: async () => {}
        }
      )

      await vi.waitFor(() => {
        expect(clientState.fence).toBe(2)
        expect(clientState.working).toBe(true)
        expect(clientState.items.some((item) => item.itemId === 'codex:thread-1:turn-1:80')).toBe(
          true
        )
      })

      expect(eventsAfterOpen.some((event) => event.type === 'snapshot')).toBe(false)
      expect(eventsAfterOpen.some((event) => event.type === 'batch')).toBe(true)
      expect(clientState.items).toHaveLength(81)
      expect(clientState.items[0]?.itemId).toBe('codex:thread-1:turn-1:0')
      expect(clientState.items.at(-1)?.itemId).toBe('codex:thread-1:turn-1:80')
    } finally {
      close()
    }
  })
})
