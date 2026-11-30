import { expect, it, vi } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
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
      const journalReads = host.journalReads
      let windowReads = 0
      vi.spyOn(host, 'journalReads').mockImplementation(async (id) => {
        const journal = await journalReads(id)
        return {
          ...journal,
          operationWindow: async (anchors) => {
            windowReads++
            const window = await journal.operationWindow(anchors)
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
    } finally {
      controller.abort()
      vi.useRealTimers()
      vi.restoreAllMocks()
      await wait
      await rig.dispose()
    }
  }
)
