import { describe, expect, it } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { ENV, LEAF_ID, NOW, WT } from '../testing/web-session-tabs-sync.test-fixture'
import { buildMirroredAgentStatusPatch } from './agent-status-patch'

const HOST_TAB_ID = 'host-tab-1'
const PANE_KEY = `${toWebTerminalSurfaceTabId(HOST_TAB_ID)}:${LEAF_ID}`
const SESSION = { key: 'session_id' as const, id: 'host-conversation' }

function hostFrame(
  state: AgentStatusEntry['state'],
  at: number,
  fields: Partial<AgentStatusEntry> = {}
): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${HOST_TAB_ID}::${LEAF_ID}`,
    title: 'Claude Code',
    parentTabId: HOST_TAB_ID,
    leafId: LEAF_ID,
    isActive: true,
    status: 'ready',
    terminal: 'term_claude',
    agentStatus: {
      state,
      prompt: 'fix the build',
      agentType: 'claude',
      paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
      worktreeId: WT,
      providerSession: SESSION,
      updatedAt: at,
      stateStartedAt: at,
      stateHistory: [],
      ...fields
    }
  }
}

describe('a mirrored pane idle after a turn', () => {
  // A host's Claude pane whose turn ended between two periodic captures.
  function applyFrame(
    store: ReturnType<typeof createTestStore>,
    frame: RuntimeMobileSessionTerminalClientTab | RuntimeMobileSessionTerminalClientTab[]
  ): void {
    const patch = buildMirroredAgentStatusPatch(
      store.getState(),
      [],
      Array.isArray(frame) ? frame : [frame],
      [],
      ENV,
      WT,
      new Set(),
      NOW
    )
    store.setState(patch ?? {})
  }

  function idleAfterTurn(): ReturnType<typeof createTestStore> {
    const store = createTestStore()
    applyFrame(store, hostFrame('working', NOW - 5_000))
    applyFrame(store, hostFrame('done', NOW - 1_000))
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('done')
    return store
  }

  // QA's case: the user quits (Ctrl+D, exit 0) and the pane's shell is back. The client sees no
  // shell foreground for a mirrored pane; only the host's frame says the user ended the session.
  it('forgets the session once the host marks its user ended it', () => {
    const store = idleAfterTurn()
    store.getState().captureAllSleepingAgentSessions('periodic')
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()

    // The host restates the same status, marked.
    applyFrame(store, hostFrame('done', NOW - 1_000, { resumeRetired: true }))
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()

    store.getState().captureAllSleepingAgentSessions('periodic')
    store.getState().captureAllSleepingAgentSessions('quit')
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  it('keeps a resume record of its session', () => {
    const store = idleAfterTurn()

    store.getState().captureAllSleepingAgentSessions('periodic')

    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toMatchObject({
      agent: 'claude',
      providerSession: SESSION,
      connectionId: ENV,
      worktreeId: WT,
      prompt: ''
    })
  })

  // The pane's shell came back: its exit retired the record, and the agent's last status is stale.
  it('does not restore a record a witnessed exit cleared', () => {
    const store = idleAfterTurn()
    store.getState().captureAllSleepingAgentSessions('periodic')
    store.getState().setPaneForegroundAgent(PANE_KEY, { agent: null, shellForeground: true })
    store.getState().clearSleepingAgentSession(PANE_KEY)

    store.getState().captureAllSleepingAgentSessions('periodic')
    store.getState().captureAllSleepingAgentSessions('quit')

    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  // A fresher client status wins the pane's presentation, not the host's user-end mark.
  it('forgets it while a fresher client status holds the pane', () => {
    const store = idleAfterTurn()
    store.getState().captureAllSleepingAgentSessions('periodic')
    const statuses = store.getState().agentStatusByPaneKey
    const current = statuses.get(PANE_KEY)!
    store.setState({
      agentStatusByPaneKey: statuses.replace([[PANE_KEY, { ...current, updatedAt: NOW - 100 }]])
    })

    applyFrame(store, hostFrame('done', NOW - 500, { prompt: '', resumeRetired: true }))

    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.updatedAt).toBe(NOW - 100)
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.resumeRetired).toBe(true)
    expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeUndefined()
  })

  // The client's clock runs years ahead of this host's, so only the host row's identity can order them.
  it('shows a launch seed over the repeated old done, then the host result', () => {
    const store = idleAfterTurn()
    store
      .getState()
      .setAgentStatus(PANE_KEY, { state: 'working', prompt: 'next', agentType: 'claude' })

    applyFrame(store, hostFrame('done', NOW - 1_000))
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('working')

    applyFrame(store, hostFrame('done', NOW - 100, { prompt: 'next' }))
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('done')
  })

  // A later idle title renews the host's done row but keeps its evidence time.
  it('ends a launch seed when the host renews its done without new evidence', () => {
    const store = idleAfterTurn()
    store
      .getState()
      .setAgentStatus(PANE_KEY, { state: 'working', prompt: 'next', agentType: 'claude' })

    applyFrame(store, hostFrame('done', NOW - 100, { evidenceObservedAt: NOW - 1_000 }))
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('done')
  })

  // The host's frame after a quit, as its projection builds it for a pane whose user typed
  // `claude` (no launch agent): it names the session but no agent.
  const typedQuitFrame = (fields: Partial<AgentStatusEntry> = {}) =>
    hostFrame('done', NOW - 500, {
      prompt: '',
      agentType: undefined,
      resumeRetired: true,
      ...fields
    })

  it('keeps a record of another session or another agent', () => {
    for (const fields of [
      { providerSession: { key: 'session_id' as const, id: 'other-conversation' } },
      { agentType: 'codex' as const }
    ]) {
      const store = idleAfterTurn()
      store.getState().captureAllSleepingAgentSessions('periodic')

      applyFrame(store, typedQuitFrame(fields))

      expect(store.getState().sleepingAgentSessionsByPaneKey[PANE_KEY]).toBeDefined()
    }
  })
})

it('takes the host renewing only the evidence of a quiet background wait', () => {
  const store = createTestStore()
  const receipts = [0, 15, 30, 45].map((minute) => {
    const at = NOW + minute * 60_000
    const frame = hostFrame('working', NOW, {
      workingMode: 'monitoring',
      mainAgent: { state: 'done', stateStartedAt: NOW, shellEndWatched: true },
      evidenceObservedAt: at
    })
    store.setState(
      buildMirroredAgentStatusPatch(store.getState(), [], [frame], [], ENV, WT, new Set(), at) ?? {}
    )
    const { agentStatusByPaneKey, agentStatusEpoch, sortEpoch } = store.getState()
    return [
      agentStatusByPaneKey.get(PANE_KEY)?.mirroredEvidenceReceivedAt,
      agentStatusEpoch,
      sortEpoch
    ]
  })

  const [, statusEpoch, sortEpoch] = receipts[0]!
  expect(receipts).toEqual([
    [NOW, statusEpoch, sortEpoch],
    [NOW + 900_000, statusEpoch, sortEpoch],
    [NOW + 1_800_000, statusEpoch, sortEpoch],
    [NOW + 2_700_000, statusEpoch, sortEpoch]
  ])
})
