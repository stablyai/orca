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

  // Reconnect replays of PreToolUse/PostToolUse still update open-tool state without resetting `since`.
  relayClaude(
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_use_id: 'tool-replay-1',
      tool_input: { command: 'pnpm build' }
    },
    { isReplay: true }
  )
  expect(cleared).toBe(0)
  expect(observed[0].stillWaiting()).toBe(true)
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(2)
  expect(observed[1].toolMaybeOpen).toBe(true)
  expect(observed[1].since).toBe(observed[0].since)

  relayClaude(
    {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_use_id: 'tool-replay-1',
      tool_input: { command: 'pnpm build' }
    },
    { isReplay: true }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(3)
  expect(observed[2].toolMaybeOpen).toBe(false)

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
  expect(observed).toHaveLength(3)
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
