import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

const RESET = NOW + 60 * 60_000
let rig: QueuedMessageTestRig | undefined

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
})
afterEach(async () => {
  vi.useRealTimers()
  await rig?.dispose()
})

/** A chat that Orca asked to stop at 9% left, and that then ended its turn. */
async function stoppedChat() {
  let clock = NOW
  let usedPercent = 50
  let reads = 0
  const read = () => {
    reads += 1
    return {
      provider: 'codex' as const,
      session: { usedPercent, windowMinutes: 300, resetsAt: RESET, resetDescription: null },
      weekly: null,
      updatedAt: clock,
      error: null,
      status: 'ok' as const
    }
  }
  const current = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {},
      accountUsage: async () => ({ scope: 'a', account: { key: 'a', read, refresh: () => true } })
    },
    hostDeps: {
      usageLimitWarning: {
        percentLeft: () => 10,
        action: () => 'stop',
        readOpenCodeGoLimits: async () => null
      }
    }
  })
  rig = current
  /** The agent says something: a chat is checked when there is news of it. */
  const work = async () => {
    vi.advanceTimersByTime(30_000)
    current
      .providerEvents()
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'running-turn', ordinal: 9 },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'On it.' }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await current.host.flushStreamedEvents(SESSION)
  }
  /** Half a minute goes by once: more would also expire the host's own deadlines. */
  const checkThen = (seen: () => void) => {
    vi.advanceTimersByTime(30_000)
    return eventually(seen)
  }
  const notices = () =>
    current.dispatch.mock.calls.flatMap(([{ clientMessageId, body }]) =>
      body.blocks.flatMap((block) =>
        block.type === 'text' && block.text.startsWith('Automatic notice from Orca')
          ? [{ clientMessageId, text: block.text }]
          : []
      )
    )
  const pause = () => current.store.getRecord(SESSION)?.usageLimitPause

  await eventually(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await current.store.setSessionTabVisibility(SESSION, true)
  const finish = await openBatchTurn(current)
  // The turn is first seen at 50%: one that begins under the threshold isn't asked to stop.
  const earlier = reads
  await work()
  await checkThen(() => expect(reads).toBeGreaterThan(earlier))
  usedPercent = 91
  await work()
  await checkThen(() => expect(notices()).toHaveLength(1))
  await current.host.settleLateDispatch({
    sessionId: SESSION,
    clientMessageId: notices()[0]!.clientMessageId,
    providerIdentity: { provider: 'codex', threadId: THREAD, turnId: 'running-turn', ordinal: 1 }
  })
  await finish('success')
  await eventually(() => expect(pause()).toEqual({ turnId: 'running-turn', resetsAt: RESET }))
  return {
    current,
    checkThen,
    notices,
    pause,
    reset: () => {
      clock = RESET + 2 * 60_000
      usedPercent = 0
    }
  }
}

it('continues a chat it asked to stop once the limit resets, even across a restart', async () => {
  const { current, checkThen, notices, pause, reset } = await stoppedChat()
  await current.crashRestartHostFromDisk()
  reset()
  await checkThen(() => expect(notices()).toHaveLength(2))
  expect(notices()[1]!.text).toContain('the usage limit has reset')
  await eventually(() => expect(pause()).toBeUndefined())
})

it('leaves a stopped chat to a person who wrote in it before the reset', async () => {
  const { current, checkThen, notices, pause, reset } = await stoppedChat()
  const send = vi.spyOn(current.host, 'send')
  await current.send('do this instead').result
  reset()
  await checkThen(() => expect(pause()).toBeUndefined())
  expect(send).toHaveBeenCalledTimes(1)
  expect(notices()).toHaveLength(1)
})
