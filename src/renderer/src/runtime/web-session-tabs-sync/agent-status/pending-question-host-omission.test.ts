import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  markRendererOwnedAgentStatusWrite,
  registerRendererOwnedAgentStatusPane
} from '@/lib/agent-status/ownership/renderer-owned-agent-status-registry'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { ENV, LEAF_ID, NOW, WT } from '../testing/web-session-tabs-sync.test-fixture'
import { buildMirroredAgentStatusPatch } from './agent-status-patch'

const HOST_TAB_ID = 'host-tab-1'
const TAB_ID = toWebTerminalSurfaceTabId(HOST_TAB_ID)
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

function hostFrame(agentStatus?: AgentStatusEntry): RuntimeMobileSessionTerminalClientTab {
  return {
    type: 'terminal',
    id: `${HOST_TAB_ID}::${LEAF_ID}`,
    title: 'Claude Code',
    parentTabId: HOST_TAB_ID,
    leafId: LEAF_ID,
    isActive: true,
    status: 'ready',
    terminal: 'term_claude',
    ...(agentStatus ? { agentStatus } : {})
  }
}

function hostStatus(state: AgentStatusEntry['state']): AgentStatusEntry {
  return {
    state,
    prompt: 'fix the build',
    agentType: 'claude',
    paneKey: `${HOST_TAB_ID}:${LEAF_ID}`,
    worktreeId: WT,
    updatedAt: NOW - 5_000,
    stateStartedAt: NOW - 5_000,
    stateHistory: []
  }
}

// A host frame racing a tab switch must not lose the only record of an unanswered question (#22445).
describe('a host frame without status after the pane unmounts', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function applyFrame(
    store: ReturnType<typeof createTestStore>,
    surfaces: RuntimeMobileSessionTerminalClientTab[],
    now = NOW
  ): void {
    const currentTabs = store.getState().tabsByWorktree[WT] ?? []
    const patch = buildMirroredAgentStatusPatch(
      store.getState(),
      currentTabs,
      surfaces,
      [],
      ENV,
      WT,
      new Set(),
      now
    )
    store.setState(patch ?? {})
  }

  function writeFromBytes(
    store: ReturnType<typeof createTestStore>,
    state: AgentStatusEntry['state']
  ): void {
    markRendererOwnedAgentStatusWrite(PANE_KEY)
    store
      .getState()
      .setAgentStatus(
        PANE_KEY,
        { state, prompt: 'fix the build', agentType: 'claude' },
        undefined,
        { allowOlderTimestamp: true },
        { worktreeId: WT, connectionId: ENV, tabId: TAB_ID }
      )
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe(state)
  }

  function writeFromBytesThenUnmount(
    store: ReturnType<typeof createTestStore>,
    state: AgentStatusEntry['state']
  ): void {
    const unmount = registerRendererOwnedAgentStatusPane(PANE_KEY, ENV)
    writeFromBytes(store, state)
    unmount()
  }

  it('keeps a question the host never published, until it goes stale', () => {
    for (const state of ['waiting', 'blocked'] as const) {
      const store = createTestStore()
      writeFromBytesThenUnmount(store, state)

      applyFrame(store, [hostFrame()])
      expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe(state)

      applyFrame(store, [hostFrame()], NOW + 31 * 60 * 1000)
      expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
    }
  })

  it('still drops a question the host published and then withdrew', () => {
    const store = createTestStore()
    applyFrame(store, [hostFrame(hostStatus('working'))])
    writeFromBytesThenUnmount(store, 'waiting')

    applyFrame(store, [hostFrame()])
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
  })

  it('still drops a host permission request that replaced a byte-derived row', () => {
    const store = createTestStore()
    const unmount = registerRendererOwnedAgentStatusPane(PANE_KEY, ENV)
    writeFromBytes(store, 'working')
    applyFrame(store, [hostFrame(hostStatus('blocked'))])
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)?.state).toBe('blocked')
    unmount()

    applyFrame(store, [hostFrame()])
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
  })

  it('still drops a question whose split the host closed', () => {
    const store = createTestStore()
    writeFromBytesThenUnmount(store, 'waiting')

    const otherLeaf = { ...hostFrame(), id: `${HOST_TAB_ID}::other`, leafId: 'other' }
    applyFrame(store, [otherLeaf])
    expect(store.getState().agentStatusByPaneKey.get(PANE_KEY)).toBeUndefined()
  })
})
