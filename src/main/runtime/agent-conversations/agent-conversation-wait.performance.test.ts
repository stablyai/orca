import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestMessage
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { structuredAgentSessionHandingOver } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-handing-over'
import { watchAgentSend } from './agent-conversation-wait'

// PR #52814: each output burst used to rescan the growing turn for every waiter.
it(
  'wait skips journal reads for unrelated output at N and 10N rows',
  { timeout: 15_000 },
  async () => {
    const rig = await createQueuedMessageTestRig()
    const { host } = rig
    const controller = new AbortController()
    let wait: ReturnType<typeof watchAgentSend> | undefined
    const sessionId = HOST_TEST_SESSION
    try {
      const operationId = await rig.workingSend()
      const turnId = 'live-turn'
      await rig.settleAccepted(operationId, turnId)
      // The send's own handover end rightly wakes a wait, so it must land before the bursts.
      await structuredAgentSessionHandingOver(rig.journal()).get(operationId)?.input?.finalization
        .completion
      const sink = rig.providerEvents()
      const identity = {
        provider: 'codex',
        threadId: HOST_TEST_THREAD,
        turnId,
        ordinal: 0
      } as const
      const turnItemId = agentJournalItemKey(identity)
      const writeTurn = async (state: 'running' | 'completed') => {
        sink.appendLifecycleBatch!(state, [
          {
            kind: 'item',
            identity,
            body: {
              kind: 'turn',
              turnId,
              userItemId: agentJournalSubmissionKey(operationId),
              state,
              startedAt: HOST_TEST_NOW,
              ...(state === 'completed'
                ? { completedAt: HOST_TEST_NOW + 1, outcome: 'success' as const }
                : {})
            },
            turnScope: AGENT_JOURNAL_THREAD_SCOPE
          }
        ])
        await host.flushStreamedEvents(sessionId)
      }
      await writeTurn('running')
      const reads = await host.journalReads(sessionId)
      const admitted = await rig.store.readCommandReceipt({ kind: 'global' }, operationId)
      if (admitted.verdict !== 'readable') {
        throw new Error('expected an admitted send')
      }
      const chat = {
        sessionId,
        operationId,
        fingerprint: agentSessionSendBodyFingerprint(sessionId, hostTestMessage('work on this')),
        commandFingerprint: admitted.receipt.fingerprint,
        epoch: (await reads.cursor()).epoch,
        fence: 1
      }
      const firstRead = Promise.withResolvers<void>()
      const historySpy = vi.spyOn(host, 'history')
      const journalReads = host.journalReads
      let windowReads = 0
      vi.spyOn(host, 'journalReads').mockImplementation(async (id) => {
        const journal = await journalReads(id)
        return {
          ...journal,
          operationWindow: async (anchors, options) => {
            windowReads++
            const window = await journal.operationWindow(anchors, options)
            firstRead.resolve()
            return window
          }
        }
      })

      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      wait = watchAgentSend(host, chat, QUEUED_RIG_CALLER.callerKey, 10_000, controller.signal)
      await Promise.race([
        firstRead.promise,
        wait.then((verdict) => {
          throw new Error(`wait exited before reading the live turn: ${JSON.stringify(verdict)}`)
        })
      ])
      const readsPerBurst: number[] = []
      for (const [from, to] of [
        [0, 100],
        [100, 1_000]
      ]) {
        const before = windowReads
        const batch = Array.from({ length: to - from }, (_, index) => ({
          kind: 'item' as const,
          identity: { ...identity, ordinal: from + index + 1 },
          body: {
            kind: 'tool-call' as const,
            name: 'test',
            input: null,
            state: 'completed' as const
          },
          turnScope: { kind: 'turn' as const, turnItemId }
        }))
        expect(sink.appendLifecycleBatch!(`output-${to}`, batch)).toMatchObject({ accepted: true })
        await host.flushStreamedEvents(sessionId)
        await vi.advanceTimersByTimeAsync(2_000)
        readsPerBurst.push(windowReads - before)
      }
      expect(readsPerBurst).toEqual([0, 0])

      await writeTurn('completed')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await wait).toEqual({ status: 'done', turn: 'own', outcome: 'success' })
      expect(historySpy).not.toHaveBeenCalled()
    } finally {
      controller.abort()
      vi.useRealTimers()
      vi.restoreAllMocks()
      await wait
      await rig.dispose()
    }
  }
)

it('keyed turn-completion feed and commit cache avoid host-wide visits and repeated item scans', async () => {
  const { StructuredAgentSessionTurnCompletionFeed } =
    await import('../../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed')
  const { structuredSendEvidenceChanged } =
    await import('../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation')

  const location = {
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    wslDistro: null,
    workspaceKind: 'git-worktree',
    workspaceId: 'w1'
  } as const
  const sessions = new Map([
    [
      'target',
      {
        journal: { cursor: () => ({ epoch: 'e1', sequence: 1 }), isClosed: false },
        params: { location }
      }
    ],
    [
      'other',
      {
        journal: { cursor: () => ({ epoch: 'e1', sequence: 1 }), isClosed: false },
        params: { location }
      }
    ]
  ])
  const feed = new StructuredAgentSessionTurnCompletionFeed({
    sessions,
    now: () => 1_000,
    reobserve: () => {},
    readStatusState: async () => null,
    readChildWork: () => undefined
  })

  let targetVisits = 0
  const unsubscribes = Array.from({ length: 12 }, (_, index) =>
    feed.subscribe({
      id: `wait-${index}`,
      sessionId: 'target',
      emit: () => {
        targetVisits += 1
      }
    })
  )
  const makeState = (seq: number, turnState: 'running' | 'completed') => ({
    epoch: 'e1',
    sequence: seq,
    state: {
      summary: {
        status: turnState === 'running' ? ('working' as const) : ('idle' as const),
        latestPrompt: ''
      },
      latestRequest: {
        kind: 'turn' as const,
        id: 't1',
        turnState,
        settledAt: turnState === 'completed' ? 1_000 : undefined,
        outcome: turnState === 'completed' ? ('success' as const) : null
      },
      pendingPromptIds: [],
      owesWork: false
    }
  })
  // Baseline + running + completed on an unrelated session must produce zero visits to target waiters.
  feed.observeProjection('other', makeState(1, 'running'))
  feed.observeProjection('other', makeState(2, 'completed'))
  expect(targetVisits).toBe(0)

  // Shared commit classification runs once across 12 waiters on the same output-only commit.
  let itemReads = 0
  const items = Array.from({ length: 100 }, () => ({
    get body() {
      itemReads += 1
      return { kind: 'tool-call' as const, name: 'bash', input: null, state: 'completed' as const }
    }
  }))
  const hint = {
    kind: 'commit' as const,
    source: null,
    journal: null,
    cursor: { epoch: 'e1', sequence: 5 },
    commit: {
      cursor: { epoch: 'e1', sequence: 5 },
      inputChanged: false,
      publication: { items, cards: [], receipts: [], invalidatedItemIds: [], referencedUploads: [] }
    }
  }
  for (let i = 0; i < 12; i += 1) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal publication shape for classification test
    expect(structuredSendEvidenceChanged(hint as never, 'e1')).toBe(false)
  }
  expect(itemReads).toBe(100)

  for (const stop of unsubscribes) {
    stop()
  }
})
