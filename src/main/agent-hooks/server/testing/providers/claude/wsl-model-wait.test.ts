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

it('applies spooled Claude events at their own age, skips older ones, keeps cached-row replays ignored, and fires aged turns at once', async () => {
  const host = createHookListenerState()
  const server = new AgentHookServer()
  const generation = server.beginRemoteRelaySession('wsl:Ubuntu')
  server.markRemoteRelaySessionCaughtUp('wsl:Ubuntu', generation)
  const observed: { paneKey: string; wait: TerminalModelWait }[] = []
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    modelWaitElapsed: async (paneKey, wait) => {
      observed.push({ paneKey, wait })
      return false
    }
  })

  const send = (
    paneKey: string,
    fields: Record<string, unknown>,
    options?: { isReplay?: boolean; spooledAgeMs?: number }
  ) => {
    const tabId = paneKey.split(':')[0]
    const body = buildBody({ session_id: `sess-${paneKey}`, ...fields }, { paneKey, tabId })
    const event = normalizeHookPayload(host, 'claude', body, 'production')!
    const envelope = buildRelayHookEnvelope(event, 'claude')
    server.ingestRemote(
      {
        ...envelope,
        ...(options?.isReplay ? { isReplay: true } : {}),
        ...(options?.spooledAgeMs !== undefined ? { spooledAgeMs: options.spooledAgeMs } : {})
      },
      'wsl:Ubuntu'
    )
  }

  // 1. Delivered PreToolUse after a live prompt opens the tool so the deadline sees toolMaybeOpen.
  const paneA = 'tab_a:11111111-1111-4111-8111-000000000001'
  send(paneA, { hook_event_name: 'UserPromptSubmit', prompt: 'run' })
  vi.advanceTimersByTime(30_000)
  send(
    paneA,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_use_id: 'tool-a',
      tool_input: { command: 'sleep 840' }
    },
    { isReplay: true, spooledAgeMs: 10_000 }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneA)?.wait.toolMaybeOpen).toBe(true)

  // 2. Delivered event older than the last applied hook is skipped (cannot re-open an ended tool).
  const paneB = 'tab_b:11111111-1111-4111-8111-000000000002'
  send(paneB, { hook_event_name: 'UserPromptSubmit', prompt: 'run' })
  send(paneB, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-b',
    tool_input: { command: 'echo hi' }
  })
  send(paneB, {
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-b',
    tool_input: { command: 'echo hi' }
  })
  vi.advanceTimersByTime(60_000)
  send(
    paneB,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_use_id: 'tool-b',
      tool_input: { command: 'echo hi' }
    },
    { isReplay: true, spooledAgeMs: 90_000 }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneB)?.wait.toolMaybeOpen).toBe(false)

  // 3. A cached-row replay (no spooledAgeMs) is still ignored when a wait exists.
  const paneC = 'tab_c:11111111-1111-4111-8111-000000000003'
  send(paneC, { hook_event_name: 'UserPromptSubmit', prompt: 'active' })
  send(
    paneC,
    {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_use_id: 'tool-c',
      tool_input: { command: 'sleep 840' }
    },
    { isReplay: true }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneC)?.wait.toolMaybeOpen).toBe(false)

  // 4. A turn delivered ten minutes old is due at once.
  const paneD = 'tab_d:11111111-1111-4111-8111-000000000004'
  send(
    paneD,
    { hook_event_name: 'UserPromptSubmit', prompt: 'stalled during outage' },
    { isReplay: true, spooledAgeMs: TERMINAL_MODEL_WAIT_MS }
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(observed.find((o) => o.paneKey === paneD)).toBeDefined()

  // 5. An aged spooled PostToolBatch pulls a rearmed 10-minute timer forward to fire at at + 10m.
  const paneE = 'tab_e:11111111-1111-4111-8111-000000000005'
  send(paneE, { hook_event_name: 'UserPromptSubmit', prompt: 'batch' })
  send(paneE, { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 't0' }] })
  send(paneE, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-e',
    tool_input: { command: 'sleep 10' }
  })
  // Rearm the batching pane's timer at +10m while the tool appears open, then advance 2m.
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS + 120_000)
  expect(observed.find((o) => o.paneKey === paneE)).toBeUndefined()
  // Spooled PostToolBatch from 11m ago arrives: already past its 10m deadline, so it must fire immediately.
  send(
    paneE,
    { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 'tool-e' }] },
    { isReplay: true, spooledAgeMs: 11 * 60_000 }
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(observed.find((o) => o.paneKey === paneE)?.wait.toolMaybeOpen).toBe(false)

  // 6. Malformed spooledAgeMs (non-replay or out of range) is rejected at the trust boundary.
  const paneF = 'tab_f:11111111-1111-4111-8111-000000000006'
  send(
    paneF,
    { hook_event_name: 'UserPromptSubmit', prompt: 'bad' },
    { isReplay: false, spooledAgeMs: 1000 }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneF)).toBeUndefined()
})

it('treats remote waits as blind while their relay link is down or catching up, and trusts the tool set once caught up', async () => {
  const host = createHookListenerState()
  const server = new AgentHookServer()
  const observed: { paneKey: string; toolMaybeOpen: boolean }[] = []
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    modelWaitElapsed: async (paneKey, wait) => {
      observed.push({ paneKey, toolMaybeOpen: wait.toolMaybeOpen })
      return false
    }
  })

  const send = (paneKey: string, fields: Record<string, unknown>, connectionId = 'wsl:Ubuntu') => {
    const tabId = paneKey.split(':')[0]
    const body = buildBody({ session_id: `sess-${paneKey}`, ...fields }, { paneKey, tabId })
    const event = normalizeHookPayload(host, 'claude', body, 'production')!
    server.ingestRemote(buildRelayHookEnvelope(event, 'claude'), connectionId)
  }

  // Link comes up and catches up.
  const gen1 = server.beginRemoteRelaySession('wsl:Ubuntu')
  server.markRemoteRelaySessionCaughtUp('wsl:Ubuntu', gen1)

  // 1. Link caught up: empty tool set -> toolMaybeOpen: false (main's behavior).
  const paneCaughtUp = 'tab_up:11111111-1111-4111-8111-000000000010'
  send(paneCaughtUp, { hook_event_name: 'UserPromptSubmit', prompt: 'quiet turn' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneCaughtUp)?.toolMaybeOpen).toBe(false)

  // 2. Link ended, empty tool set (Trace 2): deadline tells the screen look a tool may be open.
  const paneBlindEmpty = 'tab_down_empty:11111111-1111-4111-8111-000000000011'
  send(paneBlindEmpty, { hook_event_name: 'UserPromptSubmit', prompt: 'quiet bash' })
  server.endRemoteRelaySession('wsl:Ubuntu', gen1)
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneBlindEmpty)?.toolMaybeOpen).toBe(true)

  // 3. Link ended on a batching pane with a stale open tool id (Trace 4): skips batching rearm and asks the screen.
  const gen2 = server.beginRemoteRelaySession('wsl:Ubuntu')
  server.markRemoteRelaySessionCaughtUp('wsl:Ubuntu', gen2)
  const paneBlindBatch = 'tab_down_batch:11111111-1111-4111-8111-000000000012'
  send(paneBlindBatch, { hook_event_name: 'UserPromptSubmit', prompt: 'batch turn' })
  send(paneBlindBatch, { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 't0' }] })
  send(paneBlindBatch, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-stale',
    tool_input: { command: 'echo done' }
  })
  server.endRemoteRelaySession('wsl:Ubuntu', gen2)
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneBlindBatch)?.toolMaybeOpen).toBe(true)

  // 4. New link begun, deadline fires before markRemoteRelaySessionCaughtUp (Trace 9): still blind.
  // Also verifies stale end/markCaughtUp from older generations cannot flip a newer generation.
  const gen3 = server.beginRemoteRelaySession('wsl:Ubuntu')
  server.markRemoteRelaySessionCaughtUp('wsl:Ubuntu', gen2)
  const paneCatchingUp = 'tab_catching_up:11111111-1111-4111-8111-000000000013'
  send(paneCatchingUp, { hook_event_name: 'UserPromptSubmit', prompt: 'mid-handover' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneCatchingUp)?.toolMaybeOpen).toBe(true)

  // Once gen3 catches up, a stale end for gen2 does not un-catch-up gen3, and batching rearms normally.
  server.markRemoteRelaySessionCaughtUp('wsl:Ubuntu', gen3)
  server.endRemoteRelaySession('wsl:Ubuntu', gen2)
  const paneBatchCaughtUp = 'tab_batch_up:11111111-1111-4111-8111-000000000014'
  send(paneBatchCaughtUp, { hook_event_name: 'UserPromptSubmit', prompt: 'batch up' })
  send(paneBatchCaughtUp, { hook_event_name: 'PostToolBatch', tool_calls: [{ tool_use_id: 't0' }] })
  send(paneBatchCaughtUp, {
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-live',
    tool_input: { command: 'sleep 840' }
  })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed.find((o) => o.paneKey === paneBatchCaughtUp)).toBeUndefined()
})
