import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildRelayHookEnvelope } from '../../../../../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { AgentHookServer } from '../../../agent-hook-server'
import { TERMINAL_MODEL_WAIT_MS, type TerminalModelWait } from '../../../server-model-wait'
import { buildBody, GOOD_PANE, PANE } from '../../server.test-fixtures'

vi.mock('../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-30T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

function setupModelWait() {
  const host = createHookListenerState()
  const server = new AgentHookServer()
  const observed: { paneKey: string; wait: TerminalModelWait }[] = []
  const clearStall = vi.fn()
  server.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    wslRelayConnectionId: (paneKey) => (paneKey === PANE ? 'wsl:Ubuntu' : undefined),
    modelWaitElapsed: async (paneKey, wait) => {
      observed.push({ paneKey, wait })
      if (observed.length === 1) {
        wait.onCleared?.(clearStall)
      }
      return true
    }
  })

  const relayClaude = (
    fields: Record<string, unknown>,
    {
      isReplay,
      paneKey = PANE,
      connectionId = 'wsl:Ubuntu',
      producer = host,
      settledToolUseId
    }: {
      isReplay?: boolean
      paneKey?: string
      connectionId?: string
      producer?: typeof host
      settledToolUseId?: string
    } = {}
  ) => {
    const body = buildBody(
      { session_id: 'wsl-session-1', ...fields },
      { paneKey, tabId: paneKey.split(':')[0] }
    )
    const event = normalizeHookPayload(producer, 'claude', body, 'production')
    if (!event) {
      throw new Error(`Expected normalized Claude event for ${String(fields.hook_event_name)}`)
    }
    const envelope = buildRelayHookEnvelope(event, 'claude')
    server.ingestRemote(
      {
        ...envelope,
        isReplay,
        ...(settledToolUseId ? { claudeSettledRequests: [{ toolUseId: settledToolUseId }] } : {})
      },
      connectionId
    )
  }
  server.beginRemoteRelaySession('wsl:Ubuntu')
  return { server, observed, clearStall, relayClaude }
}

it('keeps a confirmed stall through a replayed turn end and clears it on live activity', async () => {
  const { observed, clearStall, relayClaude } = setupModelWait()
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Fix the WSL build' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)
  expect(observed[0].wait.stillWaiting()).toBe(true)

  relayClaude({ hook_event_name: 'Stop' }, { isReplay: true })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(2)
  expect(clearStall).not.toHaveBeenCalled()
  expect(observed[0].wait.stillWaiting()).toBe(true)

  // A subsequent fresh WSL tool hook clears the recorded wait and advances `since`.
  relayClaude({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-1',
    tool_input: { command: 'pnpm test' }
  })
  expect(clearStall).toHaveBeenCalledTimes(1)
  expect(observed[0].wait.stillWaiting()).toBe(false)

  // Stop ends the model-wait timer so no further wait elapses.
  relayClaude({ hook_event_name: 'Stop' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(2)
})

it('gives a long tool a fresh window and keeps its live tool evidence across replay', async () => {
  const { server, observed, relayClaude } = setupModelWait()
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Run a long tool' })
  relayClaude({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tool-1' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS / 2)
  server.beginRemoteRelaySession('wsl:Ubuntu')
  await vi.advanceTimersByTimeAsync(10_000)
  relayClaude(
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'tool-1' },
    { isReplay: true }
  )

  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS - 10_001)
  expect(observed).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(observed).toHaveLength(1)
  expect(observed[0].wait.toolMaybeOpen).toBe(true)
})

it('observes a silent turn after one window when its tool completion was lost', async () => {
  const { server, observed, relayClaude } = setupModelWait()
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Wait for a reply' })
  relayClaude({ hook_event_name: 'PostToolBatch' })
  relayClaude({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'tool-during-cut' })
  server.ingestTerminalStatus({
    paneKey: PANE,
    tabId: 'tab-1',
    worktreeId: 'wt-1',
    connectionId: null,
    payload: { agentType: 'claude', state: 'working', prompt: 'Wait for a reply' }
  })
  expect(server.getStatusSnapshot()[0]?.connectionId).toBeNull()
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS / 2)
  server.beginRemoteRelaySession('wsl:Ubuntu')
  const reconnectedAt = Date.now()
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS - 1)
  expect(observed).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(observed).toHaveLength(1)
  expect(observed[0].wait.since).toBe(reconnectedAt)
})

it('clears an old stall on screen growth without replacing the reconnect clock', async () => {
  const { server, observed, clearStall, relayClaude } = setupModelWait()
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Wait for a reply' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)

  server.beginRemoteRelaySession('wsl:Ubuntu')
  const reconnectedAt = Date.now()
  await vi.advanceTimersByTimeAsync(20_000)
  observed[0].wait.toolSeenRunning()
  expect(clearStall).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS - 20_000)
  expect(observed).toHaveLength(2)
  expect(observed[1].wait.since).toBe(reconnectedAt)
  expect(observed[1].wait.toolMaybeOpen).toBe(true)
})

it('checks the live terminal for tools when recovering a turn started during the outage', async () => {
  const { observed, relayClaude } = setupModelWait()
  relayClaude(
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'cached-tool' },
    { isReplay: true }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS - 1)
  expect(observed).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(observed).toHaveLength(1)
  expect(observed[0].wait.toolMaybeOpen).toBe(true)
  relayClaude({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'other-tool' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(2)
  expect(observed[1].wait.toolMaybeOpen).toBe(false)
})

it('admits a replayed permission request and its exact settlement without resetting the clock', async () => {
  const { server, observed, relayClaude } = setupModelWait()
  const tool = { tool_name: 'Bash', tool_use_id: 'tool-1', tool_input: { command: 'ls' } }
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'List files' })
  relayClaude({ hook_event_name: 'PreToolUse', ...tool })
  await vi.advanceTimersByTimeAsync(1000)
  server.beginRemoteRelaySession('wsl:Ubuntu')
  const reconnectedAt = Date.now()
  relayClaude({ hook_event_name: 'PermissionRequest', ...tool }, { isReplay: true })
  expect(server.getStatusSnapshot()[0]?.state).toBe('waiting')

  await vi.advanceTimersByTimeAsync(1000)
  relayClaude(
    { hook_event_name: 'PostToolUse', ...tool, tool_use_id: 'another-tool' },
    { isReplay: true, settledToolUseId: 'tool-1' }
  )
  expect(server.getStatusSnapshot()[0]?.state).toBe('working')
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS - 1000)
  expect(observed).toHaveLength(1)
  expect(observed[0].wait.since).toBe(reconnectedAt)
  expect(observed[0].wait.toolMaybeOpen).toBe(true)
})

it('resumes checking an existing stall after a cached permission is settled', async () => {
  const { server, observed, clearStall, relayClaude } = setupModelWait()
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'List files' })
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)

  server.beginRemoteRelaySession('wsl:Ubuntu')
  relayClaude(
    { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_use_id: 'pending-tool' },
    { isReplay: true }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)
  expect(clearStall).not.toHaveBeenCalled()

  relayClaude(
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'another-tool' },
    { isReplay: true, settledToolUseId: 'pending-tool' }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(2)
  expect(clearStall).not.toHaveBeenCalled()
})

it('scopes reconnect to its link and leaves a nested replay off the parent clock', async () => {
  const { server, observed, relayClaude } = setupModelWait()
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Parent turn' })
  relayClaude({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'parent-tool' })
  const startedAt = Date.now()
  const otherLink = { paneKey: GOOD_PANE, connectionId: 'wsl:Debian' }
  server.beginRemoteRelaySession(otherLink.connectionId)
  relayClaude({ hook_event_name: 'UserPromptSubmit', prompt: 'Other turn' }, otherLink)

  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS / 2)
  server.beginRemoteRelaySession(otherLink.connectionId)
  relayClaude({ hook_event_name: 'Stop', session_id: 'nested-session' }, { isReplay: true })
  relayClaude(
    {
      hook_event_name: 'PostToolUse',
      session_id: 'nested-session',
      tool_name: 'Bash',
      tool_use_id: 'parent-tool'
    },
    { producer: createHookListenerState() }
  )
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS / 2)
  expect(observed.map(({ paneKey, wait }) => [paneKey, wait.since, wait.toolMaybeOpen])).toEqual([
    [PANE, startedAt, true]
  ])
  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS / 2)
  expect(observed.map(({ paneKey }) => paneKey)).toEqual([PANE, GOOD_PANE])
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
