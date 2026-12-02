import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildRelayHookEnvelope } from '../../../../../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { AgentHookServer } from '../../../agent-hook-server'
import { TERMINAL_MODEL_WAIT_MS, type TerminalModelWait } from '../../../server-model-wait'
import { buildBody } from '../../server.test-fixtures'
import {
  publishSystemResume,
  publishSystemSuspend
} from '../../../../../power/system-power-lifecycle'
import { WORKER_QUIET_TOOL_WAIT_MS } from '../../../../../runtime/orchestration/workers/turn-stops/worker-model-wait-report'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-30T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

it('routes WSL-relayed Claude hooks through server-model-wait and clears on Stop', async () => {
  const host = createHookListenerState()
  const server = new AgentHookServer()
  const observed: TerminalModelWait[] = []
  let cleared = 0
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    modelWaitElapsed: async (_paneKey, wait) => {
      observed.push(wait)
      if (observed.length === 1) {
        wait.onCleared?.(() => {
          cleared += 1
        })
      }
      return true
    }
  })

  const relayClaude = (fields: Record<string, unknown>, options?: { isReplay?: boolean }) => {
    const body = buildBody({ session_id: 'wsl-session-1', ...fields })
    const event = normalizeHookPayload(host, 'claude', body, 'production')
    if (!event) {
      throw new Error(`Expected normalized Claude event for ${String(fields.hook_event_name)}`)
    }
    const envelope = buildRelayHookEnvelope(event, 'claude')
    server.ingestRemote(
      options?.isReplay ? { ...envelope, isReplay: true } : envelope,
      'wsl:Ubuntu'
    )
  }

  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Fix the WSL build' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)
  expect(observed[0].stillWaiting()).toBe(true)

  // A cached replay after relay reconnect must not clear the confirmed stall or reset `since`.
  relayClaude(
    { hook_event_name: 'UserPromptSubmit', prompt: 'Fix the WSL build' },
    { isReplay: true }
  )
  expect(cleared).toBe(0)
  expect(observed[0].stillWaiting()).toBe(true)

  // A subsequent fresh WSL tool hook clears the recorded wait and advances `since`.
  relayClaude({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-1',
    tool_input: { command: 'pnpm test' }
  })
  expect(cleared).toBe(1)
  expect(observed[0].stillWaiting()).toBe(false)

  // Stop ends the model-wait timer so no further wait elapses.
  relayClaude({ hook_event_name: 'Stop' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)
})

it('deletes batching pane keys when panes close without SessionEnd across create/remove cycles', async () => {
  const host = createHookListenerState()
  const server = new AgentHookServer()
  const observedPanes: { paneKey: string; toolMaybeOpen: boolean }[] = []
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    modelWaitElapsed: async (paneKey, wait) => {
      observedPanes.push({ paneKey, toolMaybeOpen: wait.toolMaybeOpen })
      return false
    }
  })

  const relayForPane = (paneKey: string, fields: Record<string, unknown>) => {
    const tabId = paneKey.split(':')[0]
    const body = buildBody(
      {
        session_id: `session-${paneKey}`,
        ...fields
      },
      { paneKey, tabId }
    )
    const event = normalizeHookPayload(host, 'claude', body, 'production')
    if (!event) {
      throw new Error(`Expected normalized Claude event for ${String(fields.hook_event_name)}`)
    }
    server.ingestRemote(buildRelayHookEnvelope(event, 'claude'), 'wsl:Ubuntu')
  }

  // Create and close 20 panes after PostToolBatch with no SessionEnd; none should retain batching state.
  const panes = Array.from(
    { length: 20 },
    (_, i) => `tab_batch_${i}:11111111-1111-4111-8111-${String(i).padStart(12, '0')}`
  )
  for (const paneKey of panes) {
    relayForPane(paneKey, { hook_event_name: 'UserPromptSubmit', prompt: 'run' })
    relayForPane(paneKey, { hook_event_name: 'PostToolBatch' })
    server.clearPaneState(paneKey)
  }

  // Reopening each pane with an open tool (and no new PostToolBatch) must still observe model-wait
  // with toolMaybeOpen: true rather than being suppressed by a retained batching key.
  for (const paneKey of panes) {
    relayForPane(paneKey, { hook_event_name: 'UserPromptSubmit', prompt: 'again' })
    relayForPane(paneKey, {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_use_id: 'tool-open',
      tool_input: { command: 'sleep 1' }
    })
  }
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observedPanes).toHaveLength(20)
  expect(observedPanes.every((entry) => entry.toolMaybeOpen)).toBe(true)
})

function quietPaneServer(keep: boolean | Promise<boolean>) {
  const host = createHookListenerState()
  const server = new AgentHookServer()
  const checks: TerminalModelWait[] = []
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    modelWaitElapsed: async (_paneKey, wait) => {
      checks.push(wait)
      return keep
    }
  })
  const relay = (fields: Record<string, unknown>) => {
    const event = normalizeHookPayload(
      host,
      'claude',
      buildBody({ session_id: 'wsl-session-1', ...fields }),
      'production'
    )
    server.ingestRemote(buildRelayHookEnvelope(event!, 'claude'), 'wsl:Ubuntu')
  }
  return { checks, relay }
}

it('looks at an unchanged stalled pane once per wait period, not back to back', async () => {
  const { checks, relay } = quietPaneServer(true)
  relay({ hook_event_name: 'UserPromptSubmit', prompt: 'run' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS * 7)
  expect(checks).toHaveLength(7)
})

it('starts an open tool’s quiet stopwatch over after a host sleep', async () => {
  const { checks, relay } = quietPaneServer(true)
  relay({ hook_event_name: 'UserPromptSubmit', prompt: 'run' })
  relay({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-1',
    tool_input: { command: 'pnpm build' }
  })
  await vi.advanceTimersByTimeAsync(60_000)
  publishSystemSuspend()
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
  publishSystemResume()
  const woke = Date.now()
  // The timer due before the sleep runs on wake and finds no quiet time yet.
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(checks).toEqual([])
  await vi.advanceTimersByTimeAsync(WORKER_QUIET_TOOL_WAIT_MS)
  expect(checks).toHaveLength(1)
  expect(checks[0].quietFrom).toBeGreaterThanOrEqual(woke)
  relay({ hook_event_name: 'Stop' })
})

it('drops a screen check that a host sleep interrupted', async () => {
  const pending = Promise.withResolvers<boolean>()
  const { checks, relay } = quietPaneServer(pending.promise)
  relay({ hook_event_name: 'UserPromptSubmit', prompt: 'run' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(checks).toHaveLength(1)
  expect(checks[0].stillWaiting()).toBe(true)
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
  expect(checks[0].stillWaiting()).toBe(false)
  pending.resolve(false)
  await vi.advanceTimersByTimeAsync(0)
})

it('checks an open tool again one quiet interval after sleep interrupted its screen check', async () => {
  const pending = Promise.withResolvers<boolean>()
  const { checks, relay } = quietPaneServer(pending.promise)
  relay({ hook_event_name: 'UserPromptSubmit', prompt: 'run' })
  relay({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tool-1' })
  await vi.advanceTimersByTimeAsync(WORKER_QUIET_TOOL_WAIT_MS)
  expect(checks).toHaveLength(1)

  publishSystemSuspend()
  vi.setSystemTime(Date.now() + 8 * 60 * 60_000)
  publishSystemResume()
  const wokeAt = Date.now()
  pending.resolve(true)
  await vi.advanceTimersByTimeAsync(WORKER_QUIET_TOOL_WAIT_MS - 1)
  expect(checks).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(checks).toHaveLength(2)
  expect(checks[1].quietFrom).toBe(wokeAt)
  relay({ hook_event_name: 'Stop' })
})
