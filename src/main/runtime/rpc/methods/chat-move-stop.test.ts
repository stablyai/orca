import { expect, it } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  rig,
  setup
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as sessionId,
  HOST_TEST_THREAD as threadId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { RpcContext } from '../core'
import { stopSource, stopped } from './chat-move-stop'

// A move that leaves a command behind on the old computer has to be the person's choice each time.
it('warns of a new command although the person moved on after an earlier warning', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    await setup()
    const runCommand = async (turnId: string) => {
      const send = await rig.workingSend()
      await rig.settleAccepted(send, turnId)
      const { runtimeFence: fence } = rig.store.requireWritableRecord(sessionId).lease
      const turn = { provider: 'codex' as const, threadId, turnId, ordinal: 0 }
      await rig.journal().appendItem(
        turn,
        {
          kind: 'turn',
          turnId,
          startedAt: HOST_TEST_NOW,
          userItemId: agentJournalSubmissionKey(send),
          state: 'running'
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await rig
        .journal()
        .appendItem(
          { ...turn, ordinal: 1 },
          { kind: 'tool-call', name: 'Bash', input: { command: 'pnpm dev' }, state: 'running' },
          { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
        )
      await eventually(() => expect(rig.host.publishedWork(sessionId)?.toolCommand).toBeDefined())
      rig.closeSession.mockImplementationOnce(async (_, observe) => {
        observe?.({ root: 'exited', workload: 'live' })
        return true
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stop reads only these parts of the runtime.
    const ctx = {
      runtime: {
        parts: {
          bots: { records: { list: () => [] } },
          orchestration: { getOrchestrationDb: () => db },
          events: { subscriptions: { registerOwned: () => ({ releaseIfCurrent: () => {} }) } }
        }
      }
    } as unknown as RpcContext
    const move = async () => {
      const identity = {
        sessionId,
        installationId: crypto.randomUUID(),
        targetInstallationId: crypto.randomUUID(),
        targetSessionId: crypto.randomUUID(),
        // What a yes to an earlier warning once sent along.
        confirm: true
      }
      const { signal } = new AbortController()
      const answer = await stopSource(ctx, rig.host, { action: 'stop', ...identity }, signal)
      await stopped.get(sessionId)?.end()
      return answer
    }

    await runCommand('first')
    expect(await move()).toEqual({ reason: 'commands' })
    await eventually(() => expect(rig.host.publishedWork(sessionId)?.toolCommand).toBeUndefined())
    expect(await move()).toEqual({ state: 'stopped' })

    await runCommand('second')
    expect(await move()).toEqual({ reason: 'commands' })
  } finally {
    db.close()
  }
})
