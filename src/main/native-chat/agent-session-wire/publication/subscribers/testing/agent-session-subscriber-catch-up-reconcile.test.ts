import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { createCodexDispatchEchoes } from '../../../../../codex/structured/turns/codex-structured-dispatch-echo'
import { readCodexDispatchEcho } from '../../../../../codex/structured/turns/codex-dispatch-receipt-correlation'
import { structuredAgentSessionHandoverAuthority } from '../../../delivery/structured-agent-session-handing-over'
import { settleStructuredAgentSessionLateDispatch } from '../../../operations/structured-agent-session-late-dispatch'
import type { StructuredAgentSessionMutationContext } from '../../../operations/structured-agent-session-mutation-context'
import { closeTestJournalHostDatabase } from '../../../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { AgentSessionSubscribers } from '../structured-agent-session-subscribers'
import type { QueuePublication } from '../../../delivery/structured-agent-session-queued-publication'
import type { AgentSessionBackgroundTaskState } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  fixture,
  journals,
  SESSION
} from './structured-agent-session-subscriber-contract.test-fixture'

async function openCodexJournal() {
  return journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory: join(fixture.root, SESSION)
  })
}

describe('subscriber catch-up reconciliation after transient authority changes', () => {
  it('reconciles a pending send to accepted on reconnect even when live authority shifts during catch-up capture', async () => {
    const journal = await openCodexJournal()
    const clientMessageId = 'msg-1'
    await journal.appendSubmission({
      clientMessageId,
      payloadFingerprint: 'fp-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
      fence: 1
    })

    let failNextWorkFrame = false
    const subscribers = new AgentSessionSubscribers({
      readSessionJournal: () => journal,
      readWorkFrame: async (_sessionId, _journal, read) => {
        const result = await read(undefined)
        if (failNextWorkFrame) {
          failNextWorkFrame = false
          return null
        }
        return { work: null, value: result.value, current: () => true }
      }
    })

    let clientState: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
    const closeInitial = subscribers.open({
      id: 'sub-initial',
      sessionId: SESSION,
      journal,
      fence: 1,
      showsPromptSuggestions: true,
      emit: (event) => {
        clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
      }
    })

    await vi.waitFor(() => {
      expect(clientState.submissions).toHaveLength(1)
      expect(clientState.submissions[0]?.dispatchState).toBe('pending')
    })

    // Simulate remote disconnect before the late acceptance receipt and assistant reply land.
    closeInitial()
    const preAcceptCursor = clientState.cursor!

    const identity = {
      provider: 'codex' as const,
      threadId: 'thread-1',
      turnId: 'turn-1',
      ordinal: 0
    }
    const echo = {
      type: 'userMessage',
      id: 'user-item',
      content: [{ type: 'text', text: 'hello' }]
    }
    let acceptance: Promise<unknown> | undefined
    const echoes = createCodexDispatchEchoes(undefined, (id, providerIdentity) => {
      acceptance = journal.settleLateDispatch({
        clientMessageId: id,
        state: 'accepted',
        providerIdentity,
        fence: 1
      })
    })
    echoes.arm(clientMessageId, 100)
    echoes.expect(clientMessageId, 'thread-1', 'start')
    expect(readCodexDispatchEcho(echo, identity, echoes)).toBeNull()
    echoes.bindTurn(clientMessageId, 'thread-1', 'turn-1', 'start')
    await acceptance
    await journal.appendItem(
      { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 1 },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'reply from server' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )

    // Live authority transiently shifts while the reconnecting subscriber captures its catch-up frame.
    failNextWorkFrame = true
    const closeReconnect = subscribers.open({
      id: 'sub-reconnect',
      sessionId: SESSION,
      journal,
      fence: 1,
      cursor: preAcceptCursor,
      showsPromptSuggestions: true,
      emit: (event) => {
        clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
      }
    })

    try {
      await vi.waitFor(() => {
        expect(clientState.cursor?.sequence).toBe(journal.cursor().sequence)
        expect(
          clientState.submissions.find((s) => s.clientMessageId === clientMessageId)?.dispatchState
        ).toBe('accepted')
        expect(
          clientState.items.some(
            (item) =>
              item.body.kind === 'message' &&
              item.body.role === 'assistant' &&
              item.body.blocks[0]?.type === 'text' &&
              item.body.blocks[0].text === 'reply from server'
          )
        ).toBe(true)
      })
    } finally {
      closeReconnect()
    }

    await journal.close()
    await closeTestJournalHostDatabase(join(fixture.root, SESSION))
    const reopened = await openCodexJournal()
    expect(readCodexDispatchEcho(echo, identity, createCodexDispatchEchoes())).toBeNull()
    let restoredState: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
    const closeRestored = new AgentSessionSubscribers({
      readSessionJournal: () => reopened
    }).open({
      id: 'sub-after-restart',
      sessionId: SESSION,
      journal: reopened,
      fence: 1,
      showsPromptSuggestions: true,
      emit: (event) => {
        restoredState = reduceStructuredAgentSession(restoredState, { type: 'event', event })
      }
    })
    try {
      await vi.waitFor(() => {
        expect(restoredState.submissions).toMatchObject([
          { clientMessageId, dispatchState: 'accepted', providerItemId: 'codex:thread-1:turn-1:0' }
        ])
      })
    } finally {
      closeRestored()
    }
  })

  it('delivers late acceptance to a live subscriber when handover release invalidates the first capture', async () => {
    const journal = await openCodexJournal()
    const clientMessageId = 'msg-late'
    await journal.appendSubmission({
      clientMessageId,
      payloadFingerprint: 'fp-late',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'ping' }] },
      fence: 1
    })

    const releaseGate = Promise.withResolvers<void>()
    let holdFirstLateRead = false
    const subscribers = new AgentSessionSubscribers({
      readSessionJournal: () => journal,
      readWorkFrame: async (_sessionId, currentJournal, read) => {
        const before = JSON.stringify(structuredAgentSessionHandoverAuthority(currentJournal))
        const result = await read(undefined)
        if (holdFirstLateRead) {
          holdFirstLateRead = false
          await releaseGate.promise
        }
        const after = JSON.stringify(structuredAgentSessionHandoverAuthority(currentJournal))
        if (before !== after) {
          return null
        }
        return { work: null, value: result.value, current: () => true }
      }
    })

    let clientState: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
    const close = subscribers.open({
      id: 'sub-live',
      sessionId: SESSION,
      journal,
      fence: 1,
      showsPromptSuggestions: true,
      emit: (event) => {
        clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
      }
    })

    try {
      await vi.waitFor(() => {
        expect(clientState.submissions).toHaveLength(1)
        expect(clientState.submissions[0]?.dispatchState).toBe('pending')
      })

      // Mirror host commit delivery: the commit fires while handover still holds clientMessageId,
      // and the handover hold releases mid-capture before readWorkFrame finishes.
      const releaseCommit = journal.observeCommits(() => {
        holdFirstLateRead = true
        subscribers.deliverFrames(SESSION, journal, undefined, true)
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for the fields read by settleStructuredAgentSessionLateDispatch.
      const context = {
        sessions: new Map([[SESSION, { journal }]]),
        deps: {
          store: {
            getConversation: () => ({ currentFence: 1 }),
            getRecord: () => undefined
          }
        },
        sealEventSink: () => {},
        publishWorkChanged: () => {},
        now: () => 1_000
      } as unknown as StructuredAgentSessionMutationContext

      try {
        await settleStructuredAgentSessionLateDispatch(context, {
          sessionId: SESSION,
          clientMessageId,
          providerIdentity: {
            provider: 'codex',
            threadId: 'thread-1',
            turnId: 'turn-1',
            ordinal: 0
          }
        })
        releaseGate.resolve()
      } finally {
        releaseCommit()
      }

      await vi.waitFor(() => {
        expect(
          clientState.submissions.find((s) => s.clientMessageId === clientMessageId)?.dispatchState
        ).toBe('accepted')
      })
    } finally {
      close()
    }
  })

  it('ends the stream when silent changes outlast every capture, so the reader resumes from its cursor', async () => {
    const journal = await openCodexJournal()
    let changing = false
    const subscribers = new AgentSessionSubscribers({
      readSessionJournal: () => journal,
      readWorkFrame: async (_sessionId, _journal, read) => {
        const { value } = await read(undefined)
        return changing ? null : { work: null, value, current: () => true }
      }
    })
    let clientState: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
    const ended = vi.fn()
    const open = (id: string) =>
      subscribers.open({
        id,
        sessionId: SESSION,
        journal,
        fence: 1,
        ...(clientState.cursor ? { cursor: clientState.cursor } : {}),
        emit: (event) => {
          clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
        },
        end: ended
      })
    open('sub-first')
    await vi.waitFor(() => expect(clientState.cursor).not.toBeNull())

    changing = true
    await journal.appendItem(
      { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 1 },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'the reply' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    subscribers.deliverFrames(SESSION, journal, undefined, true)
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1))
    expect(clientState.items).toHaveLength(0)
    expect(subscribers.subscriberCount(SESSION)).toBe(0)

    changing = false
    const close = open('sub-second')
    try {
      await vi.waitFor(() =>
        expect(clientState.items.map((item) => item.body)).toMatchObject([
          { blocks: [{ text: 'the reply' }] }
        ])
      )
    } finally {
      close()
    }
  })

  it('withholds a changed queue list on out-of-band subscriber frames until catch-up delivers the handoff submission', async () => {
    const journal = await openCodexJournal()
    const steerCardId = 'steer-1'
    const handoffId = 'handoff-2'
    const steerBody = {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: '> Proceed?\n\nYes' }]
    }
    const waitingCards: QueuePublication['queuedMessages'] = [
      {
        messageId: steerCardId,
        position: 1,
        body: steerBody,
        state: 'waiting',
        steers: true
      }
    ]
    let queuePublication: QueuePublication = {
      queuedMessages: waitingCards,
      queuePause: null,
      nextQueuedMessageId: null
    }
    let backgroundTasks: AgentSessionBackgroundTaskState | null = null
    const subscribers = new AgentSessionSubscribers({
      readSessionJournal: () => journal,
      readQueuePublication: () => queuePublication,
      readBackgroundTasks: () => backgroundTasks,
      readBackgroundTaskLane: () => ({ kind: 'roster', fence: 1, state: backgroundTasks })
    })

    let clientState: StructuredAgentSessionState = EMPTY_STRUCTURED_AGENT_SESSION
    let sawTornHandoff = false
    const close = subscribers.open({
      id: 'sub-desktop',
      sessionId: SESSION,
      journal,
      fence: 1,
      emit: (event) => {
        clientState = reduceStructuredAgentSession(clientState, { type: 'event', event })
        const hasCard =
          clientState.queuedMessages?.some((card) => card.messageId === steerCardId) ?? false
        const hasHandoff = clientState.submissions.some(
          (row) => row.queuedMessageId === steerCardId
        )
        if (clientState.status === 'ready' && !hasCard && !hasHandoff) {
          sawTornHandoff = true
        }
      }
    })

    try {
      await vi.waitFor(() => {
        expect(clientState.queuedMessages?.map((card) => card.messageId)).toEqual([steerCardId])
        expect(clientState.nextQueuedMessageId).toBeNull()
      })

      // Unchanged card list with an updated nextQueuedMessageId still rides background-task frames.
      queuePublication = {
        queuedMessages: waitingCards,
        queuePause: null,
        nextQueuedMessageId: steerCardId
      }
      backgroundTasks = {
        state: 'monitoring',
        tasks: [{ id: 'bg-1', kind: 'command', state: 'working' }]
      }
      subscribers.republishBackgroundTasks(SESSION)
      await vi.waitFor(() => {
        expect(clientState.nextQueuedMessageId).toBe(steerCardId)
        expect(clientState.queuedMessages?.map((card) => card.messageId)).toEqual([steerCardId])
      })

      // Hand off the steer in SQLite, then run an out-of-band background-tasks frame before catch-up.
      await journal.appendSubmission({
        clientMessageId: handoffId,
        queuedMessageId: steerCardId,
        payloadFingerprint: 'fp-handoff',
        body: steerBody,
        fence: 1
      })
      queuePublication = {
        queuedMessages: [],
        queuePause: null,
        nextQueuedMessageId: null
      }
      backgroundTasks = {
        state: 'monitoring',
        tasks: [{ id: 'bg-1', kind: 'command', state: 'done' }]
      }
      subscribers.republishBackgroundTasks(SESSION)
      await vi.waitFor(() => {
        expect(clientState.backgroundTasks?.tasks?.[0]?.state).toBe('done')
      })

      // Out-of-band frame must not leak queuedMessages: [] before catch-up delivers handoff-2.
      expect(sawTornHandoff).toBe(false)
      expect(clientState.queuedMessages?.map((card) => card.messageId)).toEqual([steerCardId])
      expect(clientState.submissions).toHaveLength(0)

      // Journal catch-up then delivers the submission and empty queue atomically.
      subscribers.deliverFrames(SESSION, journal, undefined, true)
      await vi.waitFor(() => {
        expect(clientState.submissions).toMatchObject([
          { clientMessageId: handoffId, queuedMessageId: steerCardId, dispatchState: 'pending' }
        ])
        expect(clientState.queuedMessages).toEqual([])
      })
      expect(sawTornHandoff).toBe(false)
    } finally {
      close()
    }
  })
})
