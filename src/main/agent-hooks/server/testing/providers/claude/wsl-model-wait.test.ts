import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildRelayHookEnvelope } from '../../../../../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { AgentHookServer } from '../../../agent-hook-server'
import { TERMINAL_MODEL_WAIT_MS, type TerminalModelWait } from '../../../server-model-wait'
import { buildBody } from '../../server.test-fixtures'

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
      wait.onCleared?.(() => {
        cleared += 1
      })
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
