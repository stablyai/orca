import { codexTurnLifecycleIdentity } from '../../../../../codex/structured/journal/codex-structured-journal-translation-turns'
import { withPublishedWork } from '../../../observations/agent-session-published-work'
import { StructuredAgentSessionObservedWork } from '../../../observations/structured-agent-session-observed-work'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codexProviderHandle } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { createCodexDispatchEchoes } from '../../../../../codex/structured/turns/codex-structured-dispatch-echo'
import { readCodexDispatchEcho } from '../../../../../codex/structured/turns/codex-dispatch-receipt-correlation'
import { structuredAgentSessionHandoverAuthority } from '../../../delivery/structured-agent-session-handing-over'
import { settleStructuredAgentSessionLateDispatch } from '../../../operations/structured-agent-session-late-dispatch'
import type { StructuredAgentSessionMutationContext } from '../../../operations/structured-agent-session-mutation-context'
import { closeTestJournalHostDatabase } from '../../../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { AgentSessionSubscribers } from '../structured-agent-session-subscribers'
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

  it('notifies held-send observers when arming a Codex dispatch echo', () => {
    const onHeldChange = vi.fn()
    const echoes = createCodexDispatchEchoes(onHeldChange)

    expect(echoes.arm('msg-codex', 100)).toBe(true)
    expect(echoes.heldSends().has('msg-codex')).toBe(true)
    expect(onHeldChange).toHaveBeenCalledTimes(1)
  })

  it('does not retry subscriber catch-up after the session journal is replaced', async () => {
    const journal = await openCodexJournal()
    const replacement = await journals.open({
      identity: {
        sessionId: `${SESSION}-replacement`,
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle('thread-2')
      },
      stateDirectory: join(fixture.root, `${SESSION}-replacement`)
    })

    let currentOwner = journal
    const readWorkFrame = vi.fn(async () => {
      currentOwner = replacement
      return null
    })
    const subscribers = new AgentSessionSubscribers({
      readSessionJournal: () => currentOwner,
      readWorkFrame
    })

    const close = subscribers.open({
      id: 'sub-replaced',
      sessionId: SESSION,
      journal,
      fence: 1,
      emit: () => {}
    })

    try {
      await vi.waitFor(() => {
        expect(readWorkFrame).toHaveBeenCalledTimes(1)
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(readWorkFrame).toHaveBeenCalledTimes(1)
    } finally {
      close()
    }
  })
})

it.each(['turn', 'idle'])(
  'keeps delivery pending until Codex reports %s evidence',
  async (evidence) => {
    const journal = await openCodexJournal()
    const openedThrough = journal.cursor()
    const id = 'unanswered'
    await journal.appendSubmission({
      clientMessageId: id,
      payloadFingerprint: 'fp',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
      fence: 1
    })
    let write: Promise<unknown> | undefined
    const echoes = createCodexDispatchEchoes(undefined, undefined, (clientMessageId, reason) => {
      write = journal.settleLateDispatch({
        clientMessageId,
        state: 'unknown',
        reason,
        recovered: true,
        fence: 1
      })
    })
    echoes.arm(id)
    if (evidence === 'turn') {
      echoes.bindTurn(id, 'thread-1', 'turn-1', 'start')
      await journal.appendItem(
        codexTurnLifecycleIdentity(SESSION, 'turn-1'),
        { kind: 'turn', turnId: 'turn-1', state: 'running', userItemId: 'codex:thread-1:turn-1:0' },
        { fence: 1, ownerFence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      echoes.published('thread-1', 'turn-1')
    } else {
      echoes.answered(id, echoes.tick())
    }
    expect(echoes.heldSends().size).toBe(0)
    const { result, work } = await journal.history(
      { direction: 'tail', limit: 10 },
      {
        read: {
          authority: {
            handle: 'test',
            record: null,
            child: { fence: 1, heldSends: [...echoes.heldSends()] },
            handingOver: [],
            continuingUnadmitted: [],
            finalizing: [],
            openedThrough,
            operationalRevision: 0
          },
          operation: { kind: 'state' }
        }
      }
    )
    if (!result.ok || work?.result.kind !== 'state') {
      throw new Error('missing history')
    }
    const view = new StructuredAgentSessionObservedWork(journal, work.result.state, work.cursor)
    expect(withPublishedWork(result.page, view)).toMatchObject({
      working: evidence === 'turn',
      submissions: [{ clientMessageId: id, dispatchState: 'pending' }]
    })
    if (evidence === 'turn') {
      echoes.endTurn('thread-1', 'turn-1', { status: 'completed' })
    } else {
      echoes.observeStatus(false)
    }
    await write
    expect(await journal.reads.submission(id)).toMatchObject({
      dispatchState: 'unknown',
      recovered: true,
      reason:
        evidence === 'turn'
          ? 'provider_ended_before_acknowledgement'
          : 'provider_idle_before_acknowledgement'
    })
    expect(echoes.settle(id)).toBe(true)
    await journal.settleLateDispatch({
      clientMessageId: id,
      state: 'accepted',
      fence: 1,
      providerIdentity: { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 0 }
    })
    expect(await journal.reads.submission(id)).toMatchObject({ dispatchState: 'accepted' })
  }
)
