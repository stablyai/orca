import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHookListenerState } from '../../../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  parseAgentStateRuleFiles,
  RAW_BUNDLED_AGENT_STATE_RULE_FILES
} from '../../../agent-state-rules/agent-state-rules-catalog'
import { hookAuthority } from '../../../agent-state-rules/agent-state-rules-engine'
import type { AgentStatusStoreView } from '../../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'
import { terminalDeliveryRefusal } from '../../../terminal/wait/terminal-delivery-refusal'
import { evaluateTuiIdle } from '../../../terminal/wait/tui-idle-evidence'
import { readTuiIdleHookTurn } from '../../../terminal/wait/tui-idle-hook-lane'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from './orchestration-mailbox-notification-test-harness'

function kimiHookRow(
  eventName: string,
  receivedAt: number,
  extra: Readonly<Record<string, unknown>> = {}
): AgentStatusIpcPayload {
  const normalized = normalizeHookPayload(
    createHookListenerState(),
    'kimi',
    {
      paneKey: PANE_KEY,
      env: 'env-kimi',
      payload: JSON.stringify({
        hook_event_name: eventName,
        session_id: 'kimi-sess-1',
        ...extra
      })
    },
    'env-kimi'
  )
  if (!normalized) {
    throw new Error(`Expected Kimi hook payload for ${eventName}`)
  }
  return {
    ...normalized.payload,
    paneKey: PANE_KEY,
    worktreeId: WORKTREE_ID,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: null,
    receivedAt,
    stateStartedAt: receivedAt,
    observation: {
      origin: 'hook',
      authorityId: 'test-kimi-hook',
      incarnation: 1,
      revision: 1,
      observedAt: receivedAt
    }
  }
}

function createFakeHookStore() {
  let current: AgentStatusIpcPayload | null = null
  const mutationListeners = new Set<
    (event: { before: AgentStatusIpcPayload | null; after: AgentStatusIpcPayload | null }) => void
  >()
  const store: AgentStatusStoreView = {
    getStatusSnapshot: () => (current ? [current] : []),
    getStatusSnapshotForPane: (paneKey) =>
      current && current.paneKey === paneKey ? [current] : [],
    subscribeStatusRowMutations: (listener) => {
      mutationListeners.add(listener)
      return () => {
        mutationListeners.delete(listener)
      }
    },
    subscribeStatusFreshness: () => () => {}
  }
  return {
    store,
    rowsForPane: (paneKey: string) => store.getStatusSnapshotForPane(paneKey),
    publish(next: AgentStatusIpcPayload) {
      const before = current
      current = next
      for (const listener of mutationListeners) {
        listener({ before, after: next })
      }
    }
  }
}

afterEach(() => {
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('Kimi agent-state-rules hook authority and parked mailbox wake (#59804)', () => {
  it('registers Kimi with authoritative hooks in the bundled rule catalog', () => {
    const parsed = parseAgentStateRuleFiles(RAW_BUNDLED_AGENT_STATE_RULE_FILES)
    expect(parsed.some((file) => file.id === 'kimi')).toBe(true)
    expect(hookAuthority('kimi')).toBe('authoritative')
  })

  it.each(['Stop', 'Interrupt', 'StopFailure'] as const)(
    'settles a Kimi pane as ready-strong and deliverable on a fresh %s hook',
    (eventName) => {
      const now = Date.now()
      const row = kimiHookRow(eventName, now)
      const verdict = evaluateTuiIdle({
        record: { lastAgentStatus: null, lastOutputAt: now, lastOscTitle: null },
        readTailBlockedReason: () => null,
        readPositiveBodyEvidence: () => false,
        readQuietReadyBodyEvidence: () => false,
        readAgentRuleVerdict: () => null,
        readScreenInputVeto: () => null,
        readProgramSignInWaitScreen: () => false,
        titleObservedAtEpochMs: null,
        agent: 'kimi',
        firstPartyStatus: null,
        readHookTurn: () =>
          readTuiIdleHookTurn({
            agent: 'kimi',
            handles: [TERMINAL_HANDLE],
            paneKeys: [PANE_KEY],
            hookRows: [row],
            lastInputAt: now - 1_000,
            resolveBlockedText: () => null
          }),
        quiescenceMs: 500
      })

      expect(verdict).toEqual({ kind: 'ready-strong' })
      expect(
        terminalDeliveryRefusal({
          verdict,
          recognizedAgent: true,
          readScreenInputVeto: () => null
        })
      ).toBeNull()
    }
  )

  it.each([
    ['PermissionRequest', {}],
    ['PreToolUse', { tool_name: 'AskUserQuestion' }]
  ] as const)(
    'blocks readiness and refuses delivery while Kimi holds a %s wait',
    (eventName, extra) => {
      const now = Date.now()
      const row = kimiHookRow(eventName, now, extra)
      const verdict = evaluateTuiIdle({
        record: { lastAgentStatus: 'idle', lastOutputAt: now - 5_000, lastOscTitle: null },
        readTailBlockedReason: () => null,
        readPositiveBodyEvidence: () => false,
        readQuietReadyBodyEvidence: () => false,
        readAgentRuleVerdict: () => null,
        readScreenInputVeto: () => null,
        readProgramSignInWaitScreen: () => false,
        titleObservedAtEpochMs: null,
        agent: 'kimi',
        firstPartyStatus: null,
        readHookTurn: () =>
          readTuiIdleHookTurn({
            agent: 'kimi',
            handles: [TERMINAL_HANDLE],
            paneKeys: [PANE_KEY],
            hookRows: [row],
            lastInputAt: now - 1_000,
            resolveBlockedText: () => null
          }),
        quiescenceMs: 500
      })

      expect(verdict).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
      expect(
        terminalDeliveryRefusal({
          verdict,
          recognizedAgent: true,
          readScreenInputVeto: () => null
        })
      ).toEqual({ kind: 'blocked', reason: 'agent-interactive-prompt' })
    }
  )

  it('ignores a stale Kimi Stop hook that predates newer input', () => {
    const now = Date.now()
    const staleStop = kimiHookRow('Stop', now - 2_000)
    const hookTurn = readTuiIdleHookTurn({
      agent: 'kimi',
      handles: [TERMINAL_HANDLE],
      paneKeys: [PANE_KEY],
      hookRows: [staleStop],
      lastInputAt: now - 500,
      resolveBlockedText: () => null
    })
    expect(hookTurn).toBeNull()

    const verdict = evaluateTuiIdle({
      record: { lastAgentStatus: null, lastOutputAt: now, lastOscTitle: null },
      readTailBlockedReason: () => null,
      readPositiveBodyEvidence: () => false,
      readQuietReadyBodyEvidence: () => false,
      readAgentRuleVerdict: () => null,
      readScreenInputVeto: () => null,
      readProgramSignInWaitScreen: () => false,
      titleObservedAtEpochMs: null,
      agent: 'kimi',
      firstPartyStatus: null,
      readHookTurn: () => hookTurn,
      quiescenceMs: 500
    })

    expect(verdict.kind).toBe('pending')
    expect(
      terminalDeliveryRefusal({
        verdict,
        recognizedAgent: true,
        readScreenInputVeto: () => null
      })
    ).toEqual({ kind: 'unsettled' })
  })

  it('parks mail while Kimi awaits permission or closes its turn, then delivers it when Stop arrives', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const db = createDatabase('orca-kimi-hook-wake-')
    const hooks = createFakeHookStore()
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'kimi',
      foregroundProcess: 'kimi',
      getAgentStatusSnapshot: () => hooks.store.getStatusSnapshot(),
      getAgentStatusSnapshotForPane: (paneKey) => hooks.rowsForPane(paneKey),
      getPublicAgentStatusSnapshotForPane: (paneKey) => hooks.rowsForPane(paneKey)
    })
    const detach = runtime.attachAgentStatusStore(hooks.store)
    try {
      await runtime.listTerminals()
      const run = createBoundRun(db, 'Kimi worker awaiting answer')
      const pty = runtime['ptysById'].get(PTY_ID)!
      // Live Kimi pane with no OSC title rest signal of its own.
      pty.lastAgentStatus = 'idle'
      pty.lastAgentStatusObservedLive = true

      // Mail arrives while Kimi holds a PermissionRequest prompt: must park and not type.
      hooks.publish(kimiHookRow('PermissionRequest', Date.now()))
      insertDirectRunMessage(db, run.id, 'Coordinator answer')
      runtime.notifyMessageArrived(`run:${run.id}`, 'status')
      await vi.advanceTimersByTimeAsync(100)
      expect(pointerCount(write)).toBe(0)
      expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)).toEqual({
        kind: 'blocked',
        reason: 'agent-interactive-prompt'
      })

      // Kimi's Stop hook arrives: authoritative hook settles delivery and flushes parked mail
      // well before the 2000 ms delivery recheck timer fires.
      hooks.publish(kimiHookRow('Stop', Date.now() + 100))
      await vi.advanceTimersByTimeAsync(600)
      expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)).toBeNull()
      expect(pointerCount(write)).toBe(1)
      expect(write.mock.calls.map(([, data]) => data)).toEqual([
        expect.stringContaining('You have 1 orchestration message'),
        '\r'
      ])
    } finally {
      detach()
      db.close()
    }
  })

  it('parks mail when a Kimi Stop hook is stale after newer input, then delivers once the new turn Stop arrives', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    const db = createDatabase('orca-kimi-closing-turn-wake-')
    const hooks = createFakeHookStore()
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'kimi',
      foregroundProcess: 'kimi',
      getAgentStatusSnapshot: () => hooks.store.getStatusSnapshot(),
      getAgentStatusSnapshotForPane: (paneKey) => hooks.rowsForPane(paneKey),
      getPublicAgentStatusSnapshotForPane: (paneKey) => hooks.rowsForPane(paneKey)
    })
    const detach = runtime.attachAgentStatusStore(hooks.store)
    try {
      await runtime.listTerminals()
      const run = createBoundRun(db, 'Kimi worker turn closing')
      const pty = runtime['ptysById'].get(PTY_ID)!
      // Previous turn's Stop predates newer input, and the pane has no explicit idle title.
      hooks.publish(kimiHookRow('Stop', Date.now() - 5_000))
      runtime['terminalRunFacts'].recordInput(PTY_ID, 'driving', 'x', Date.now() - 2_000)
      pty.lastAgentStatus = 'idle'
      pty.lastAgentStatusObservedLive = true
      pty.lastOscTitle = null
      pty.lastOutputAt = null

      insertDirectRunMessage(db, run.id, 'Answer while turn is closing')
      runtime.notifyMessageArrived(`run:${run.id}`, 'status')
      await vi.advanceTimersByTimeAsync(100)
      expect(pointerCount(write)).toBe(0)

      // Fresh Stop hook from the closing turn arrives after lastInputAt and wakes delivery.
      vi.advanceTimersByTime(200)
      hooks.publish(kimiHookRow('Stop', Date.now()))
      await vi.advanceTimersByTimeAsync(600)
      expect(pointerCount(write)).toBe(1)
    } finally {
      detach()
      db.close()
    }
  })
})
