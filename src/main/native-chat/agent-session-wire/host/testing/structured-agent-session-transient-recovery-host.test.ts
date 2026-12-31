import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { TRANSIENT_RECOVERY_MESSAGE } from '../../recovery/structured-agent-session-transient-recovery-wiring'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER as CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

const FIRST_DELAY_MS = 10_000
const TURN = 'overloaded-turn'
let rig: QueuedMessageTestRig
let turnSettingOff: () => void

/** Real I/O still needs its timers, so only the ten-second wait is stepped by hand. */
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  rig = await createQueuedMessageTestRig({
    hostDeps: {
      transientRecovery: {
        enabled: () => true,
        onDisabled: (listener) => {
          turnSettingOff = listener
          return () => {}
        }
      }
    }
  })
})
afterEach(async () => {
  await rig.dispose()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function failTurnAndWaitForPendingContinuation() {
  const userMessage = await rig.workingSend()
  await rig.settleAccepted(userMessage, 'first')
  const scheduled = vi.spyOn(globalThis, 'setTimeout')
  const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: TURN })
  const payload = JSON.stringify({
    turnId: TURN,
    willRetry: false,
    error: { message: 'at capacity', codexErrorInfo: 'serverOverloaded' }
  })
  const turn = { kind: 'turn', turnId: TURN, providerTurnId: TURN, startedAt: NOW } as const
  const events = rig.providerEvents()
  events.appendLifecycleBatch!(
    'turn-started',
    [
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: TURN },
        body: { ...turn, state: 'running' },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await rig.host.flushStreamedEvents(SESSION)
  events.appendLifecycleBatch!(
    'turn-failed',
    [
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: `${TURN}-error` },
        body: {
          kind: 'status',
          text: 'error',
          providerFrame: {
            provider: 'codex',
            kind: 'notification:error',
            payload: {
              head: payload,
              byteLength: payload.length,
              digest: 'digest',
              truncated: false
            }
          }
        },
        turnScope: { kind: 'turn', turnItemId }
      },
      {
        kind: 'item',
        identity: { provider: 'orca', clientMessageId: TURN },
        body: { ...turn, state: 'completed', outcome: 'failure', completedAt: NOW },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await rig.host.flushStreamedEvents(SESSION)
  return vi.waitFor(
    () => {
      const index = scheduled.mock.calls.findIndex(([, delay]) => delay === FIRST_DELAY_MS)
      const result = scheduled.mock.results[index]
      if (result?.type !== 'return') {
        throw new Error('No continuation was scheduled')
      }
      return result.value
    },
    { timeout: 5_000 }
  )
}

const continuations = () =>
  rig.dispatch.mock.calls.filter(([call]) =>
    JSON.stringify(call).includes(TRANSIENT_RECOVERY_MESSAGE)
  ).length

it('continues a chat whose Codex turn failed on a temporary error', async () => {
  await failTurnAndWaitForPendingContinuation()
  await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS)
  await vi.waitFor(() => expect(continuations()).toBe(1), { timeout: 5_000 })
})

it.each<[string, () => unknown]>([
  ['a user send', () => rig.send('never mind').result],
  ['Stop', () => rig.stop()],
  [
    'an option change',
    () => {
      const change = { key: 'model', value: 'other' }
      return rig.host.mutations.setOption(CALLER, {
        envelope: rig.envelope(change, 'agentSession.setOption', hostTestOperationId()),
        ...change
      })
    }
  ],
  [
    'a target selection',
    () => {
      const change = { targetSelection: { agent: 'claude' as const } }
      return rig.host.mutations.setTargetSelection(CALLER, {
        envelope: rig.envelope(change, 'agentSession.setTargetSelection', hostTestOperationId()),
        ...change
      })
    }
  ],
  [
    'a launch option sync',
    () =>
      rig.host.mutations.applyLaunchOptionsBatch([SESSION], {
        provider: 'codex',
        options: { model: 'other' }
      })
  ],
  ['closing the chat', () => rig.host.close(SESSION, 'user-close')],
  ['moving the chat', () => rig.host.stopForMove(SESSION, 'move-1')],
  ['quitting', () => rig.host.stopDelivery()],
  ['turning the setting off', () => turnSettingOff()]
])('%s withdraws the pending continuation before anything else runs', async (_name, act) => {
  const pending = await failTurnAndWaitForPendingContinuation()
  const cleared = vi.spyOn(globalThis, 'clearTimeout')
  const acted = act()
  // Checked before awaiting: the withdrawal must not wait behind the action's own work.
  expect(cleared.mock.calls.some(([timer]) => timer === pending)).toBe(true)
  await acted
  await vi.advanceTimersByTimeAsync(FIRST_DELAY_MS)
  expect(continuations()).toBe(0)
})
