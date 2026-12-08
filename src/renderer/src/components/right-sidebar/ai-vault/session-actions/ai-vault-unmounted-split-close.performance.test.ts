import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'

const {
  closeTerminalTab,
  commitTerminalSurfaceClose,
  getStoreState,
  resolveStructuredAgentSessionOwner,
  startTerminalTabProviderRetirement
} = vi.hoisted(() => ({
  closeTerminalTab: vi.fn(),
  commitTerminalSurfaceClose: vi.fn(),
  getStoreState: vi.fn(),
  resolveStructuredAgentSessionOwner: vi.fn(),
  startTerminalTabProviderRetirement: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: getStoreState } }))
vi.mock('@/components/terminal/tab-lifecycle/terminal-tab-actions', () => ({
  closeTerminalTab
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  resolveStructuredAgentSessionOwner
}))
vi.mock('@/store/terminals/retirement/terminal-tab-close-providers', () => ({
  startTerminalTabProviderRetirement
}))
vi.mock('@/store/terminals/retirement/terminal-surface-close-intent', () => ({
  commitTerminalSurfaceClose
}))

const { closeAiVaultSessionTabs } = await import('./ai-vault-session-delete-tabs')

function makeSession(): AiVaultSession {
  return {
    id: 'row-1',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'codex',
    sessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
    title: 'Test session',
    cwd: '/repo',
    branch: null,
    model: null,
    filePath:
      '/home/.codex/sessions/2026/11/18/rollout-2026-11-18T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51.jsonl',
    codexHome: null,
    createdAt: null,
    updatedAt: null,
    modifiedAt: '2026-11-18T10:00:00.000Z',
    messageCount: 2,
    totalTokens: 100,
    previewMessages: [],
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: 'codex resume 0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51',
    subagent: null
  }
}

afterEach(() => {
  closeTerminalTab.mockReset()
  commitTerminalSurfaceClose.mockReset()
  getStoreState.mockReset()
  resolveStructuredAgentSessionOwner.mockReset()
  startTerminalTabProviderRetirement.mockReset()
})

// Guards STA-21390 (follow-up to PR #54379): closing K matched unmounted leaves in a parked split
// must build the fleet PTY-ownership inventory once (O(N + K)), not 2K times (O(K * N)).
describe('closeUnmountedTerminalSplitPane fleet-scale inventory contract', () => {
  it('walks unrelated fleet tabs once across K matched unmounted leaves instead of 2K times', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession()
    const leafKeep = '44444444-4444-4444-8444-444444444444'
    const matchedLeaves = Array.from(
      { length: 10 },
      (_, i) => `55555555-5555-4555-8555-5555555555${String(i).padStart(2, '0')}`
    )
    let root: TerminalLayoutSnapshot['root'] = { type: 'leaf', leafId: leafKeep }
    const ptyIdsByLeafId: Record<string, string> = { [leafKeep]: 'pty-keep' }
    const agentStatusByPaneKey = new Map<string, Record<string, unknown>>()
    for (const [index, leafId] of matchedLeaves.entries()) {
      root = {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: root,
        second: { type: 'leaf', leafId }
      }
      ptyIdsByLeafId[leafId] = `pty-delete-${index}`
      const paneKey = makePaneKey('tab-split', leafId)
      agentStatusByPaneKey.set(paneKey, {
        paneKey,
        worktreeId: 'wt-local',
        tabId: 'tab-split',
        agentType: 'codex',
        providerSession: { key: 'session_id', id: session.sessionId }
      })
    }
    let currentLayout: TerminalLayoutSnapshot = {
      root,
      activeLeafId: matchedLeaves[0],
      expandedLeafId: null,
      ptyIdsByLeafId
    }
    const unrelatedTabs = Array.from({ length: 40 }, (_, i) => ({
      id: `tab-other-${i}`,
      ptyId: `pty-other-${i}`
    }))
    const ptyIdsByTabId: Record<string, string[]> = {
      'tab-split': ['pty-keep', ...matchedLeaves.map((_, i) => `pty-delete-${i}`)]
    }
    let unrelatedTabInventoryReads = 0
    for (const tab of unrelatedTabs) {
      Object.defineProperty(ptyIdsByTabId, tab.id, {
        enumerable: true,
        get() {
          unrelatedTabInventoryReads += 1
          return [tab.ptyId]
        }
      })
    }
    getStoreState.mockReturnValue({
      agentStatusByPaneKey,
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: {
        'wt-local': [{ id: 'tab-split', ptyId: 'pty-keep' }, ...unrelatedTabs]
      },
      unifiedTabsByWorktree: {},
      ptyIdsByTabId,
      get terminalLayoutsByTabId() {
        return { 'tab-split': currentLayout }
      },
      lastKnownRelayPtyIdByTabId: {},
      deferredSshSessionIdsByTabId: {},
      pendingReconnectPtyIdByTabId: {},
      runtimePaneTitlesByTabId: {},
      worktreesByRepo: {
        'repo-1': [{ id: 'wt-local', repoId: 'repo-1', path: '/repo' }]
      },
      folderWorkspaces: [],
      repos: [{ id: 'repo-1', path: '/repo' }],
      suppressPtyExit: vi.fn(),
      setCacheTimerStartedAt: vi.fn(),
      retireAgentPaneAuthority: vi.fn(),
      clearTabPtyId: vi.fn(),
      clearTabLaunchAgent: vi.fn(),
      setTabLayout: vi.fn((_tabId: string, next: TerminalLayoutSnapshot) => {
        currentLayout = next
      }),
      updateTabTitle: vi.fn()
    })

    expect(closeAiVaultSessionTabs(session)).toBe(10)
    expect(startTerminalTabProviderRetirement).toHaveBeenCalledTimes(10)
    // Hardcoded O(N) budget: 40 unrelated tabs walked once, vs 800 (2 * 10 * 40) before STA-21390.
    expect(unrelatedTabInventoryReads).toBe(40)
    expect(currentLayout).toMatchObject({
      root: { type: 'leaf', leafId: leafKeep },
      ptyIdsByLeafId: { [leafKeep]: 'pty-keep' }
    })
  })
})
