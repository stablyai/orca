import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { personWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { registerMountedTerminalLeafCloser } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'

const {
  closeTerminalTab,
  commitTerminalSurfaceClose,
  getStoreState,
  resolveStructuredAgentSessionOwner,
  sendLayoutCommandToOwner,
  startTerminalTabProviderRetirement
} = vi.hoisted(() => ({
  closeTerminalTab: vi.fn(),
  commitTerminalSurfaceClose: vi.fn(),
  getStoreState: vi.fn(),
  resolveStructuredAgentSessionOwner: vi.fn(),
  sendLayoutCommandToOwner: vi.fn(),
  startTerminalTabProviderRetirement: vi.fn()
}))

vi.mock('@/store/index', () => ({ useAppStore: { getState: getStoreState } }))
vi.mock('@/components/terminal/tab-lifecycle/terminal-tab-actions', () => ({
  closeTerminalTab
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionOwnerForTab: (
    state: Parameters<typeof resolveStructuredAgentSessionOwner>[0],
    tab: { executionHostId?: string; worktreeId: string }
  ) => tab.executionHostId ?? resolveStructuredAgentSessionOwner(state, tab.worktreeId)
}))
vi.mock('@/runtime/workspace-layout/commands/layout-owner-command', () => ({
  sendLayoutCommandToOwner
}))
vi.mock('@/store/terminals/retirement/terminal-tab-close-providers', () => ({
  startTerminalTabProviderRetirement
}))
vi.mock('@/store/terminals/retirement/terminal-surface-close-intent', () => ({
  commitTerminalSurfaceClose
}))

const {
  closeAiVaultSessionTabs,
  executeAiVaultSessionDeleteWithTabClose,
  findAiVaultSessionOpenTabs
} = await import('./ai-vault-session-delete-tabs')

function makeLookupState(
  slices: Record<string, unknown>
): Parameters<typeof findAiVaultSessionOpenTabs>[0] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test fixture containing only the store slices findAiVaultSessionOpenTabs reads.
  return slices as unknown as Parameters<typeof findAiVaultSessionOpenTabs>[0]
}

function makeSession(overrides: Partial<AiVaultSession>): AiVaultSession {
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
    subagent: null,
    ...overrides
  }
}

afterEach(() => {
  closeTerminalTab.mockReset()
  commitTerminalSurfaceClose.mockReset()
  getStoreState.mockReset()
  resolveStructuredAgentSessionOwner.mockReset()
  startTerminalTabProviderRetirement.mockReset()
})

describe('findAiVaultSessionOpenTabs', () => {
  it('collects matching sole-pane tabs on the session host, excludes other hosts, and isolates split panes', () => {
    resolveStructuredAgentSessionOwner.mockImplementation((_state: unknown, worktreeId: string) =>
      worktreeId === 'wt-remote' ? 'runtime:env-1' : LOCAL_EXECUTION_HOST_ID
    )
    const session = makeSession({ agent: 'opencode2', sessionId: 'ses_1' })
    const leaf1 = '11111111-1111-4111-8111-111111111111'
    const leaf2 = '22222222-2222-4222-8222-222222222222'
    const leaf3 = '33333333-3333-4333-8333-333333333333'
    const leafKeep = '44444444-4444-4444-8444-444444444444'
    const leafSplitMatch = '55555555-5555-4555-8555-555555555555'
    const leafAllA = '66666666-6666-4666-8666-666666666666'
    const leafAllB = '77777777-7777-4777-8777-777777777777'
    const paneKey1 = makePaneKey('tab-local-1', leaf1)
    const paneKey2 = makePaneKey('tab-local-2', leaf2)
    const paneKey3 = makePaneKey('tab-remote', leaf3)
    const paneKeySplitMatch = makePaneKey('tab-split', leafSplitMatch)
    const paneKeyAllA = makePaneKey('tab-all-match', leafAllA)
    const paneKeyAllB = makePaneKey('tab-all-match', leafAllB)
    const state = makeLookupState({
      agentStatusByPaneKey: new Map([
        [
          paneKey1,
          {
            paneKey: paneKey1,
            worktreeId: 'wt-local',
            tabId: 'tab-local-1',
            // OSC 7501 reports OpenCode 2 panes as `opencode`.
            agentType: 'opencode',
            providerSession: { key: 'session_id', id: 'ses_1' }
          }
        ],
        [
          paneKey2,
          {
            paneKey: paneKey2,
            worktreeId: 'wt-local',
            tabId: 'tab-local-2',
            agentType: 'opencode2',
            providerSession: { key: 'session_id', id: 'ses_1' }
          }
        ],
        [
          paneKey3,
          {
            paneKey: paneKey3,
            worktreeId: 'wt-remote',
            tabId: 'tab-remote',
            agentType: 'opencode2',
            providerSession: { key: 'session_id', id: 'ses_1' }
          }
        ],
        [
          paneKeySplitMatch,
          {
            paneKey: paneKeySplitMatch,
            worktreeId: 'wt-local',
            tabId: 'tab-split',
            agentType: 'opencode2',
            providerSession: { key: 'session_id', id: 'ses_1' }
          }
        ],
        [
          paneKeyAllA,
          {
            paneKey: paneKeyAllA,
            worktreeId: 'wt-local',
            tabId: 'tab-all-match',
            agentType: 'opencode2',
            providerSession: { key: 'session_id', id: 'ses_1' }
          }
        ],
        [
          paneKeyAllB,
          {
            paneKey: paneKeyAllB,
            worktreeId: 'wt-local',
            tabId: 'tab-all-match',
            agentType: 'opencode',
            providerSession: { key: 'session_id', id: 'ses_1' }
          }
        ]
      ]),
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: {
        'wt-local': [
          { id: 'tab-local-1' },
          { id: 'tab-local-2' },
          { id: 'tab-split' },
          { id: 'tab-all-match' }
        ],
        'wt-remote': [{ id: 'tab-remote' }]
      },
      terminalLayoutsByTabId: {
        'tab-local-1': { root: { type: 'leaf', leafId: leaf1 } },
        'tab-local-2': { root: { type: 'leaf', leafId: leaf2 } },
        'tab-remote': { root: { type: 'leaf', leafId: leaf3 } },
        'tab-split': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: leafKeep },
            second: { type: 'leaf', leafId: leafSplitMatch }
          },
          ptyIdsByLeafId: { [leafKeep]: 'pty-keep', [leafSplitMatch]: 'pty-delete' }
        },
        'tab-all-match': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: leafAllA },
            second: { type: 'leaf', leafId: leafAllB }
          }
        }
      },
      unifiedTabsByWorktree: {
        'wt-local': [
          {
            id: 'chat-tab-1',
            contentType: 'agent-session',
            entityId: 'ses_1',
            executionHostId: LOCAL_EXECUTION_HOST_ID
          }
        ]
      }
    })

    expect(findAiVaultSessionOpenTabs(state, session)).toEqual({
      agentSessionTabIds: ['chat-tab-1'],
      terminalTabIds: ['tab-local-1', 'tab-local-2', 'tab-all-match'],
      terminalPanes: [
        {
          paneKey: paneKeySplitMatch,
          worktreeId: 'wt-local',
          tabId: 'tab-split',
          leafId: leafSplitMatch
        }
      ]
    })
  })

  it("never finds a viewed person's chat tab, so deleting a session leaves their tabs alone", () => {
    const session = makeSession({ agent: 'opencode2', sessionId: 'ses_1' })
    const chatTab = (id: string) => ({
      id,
      contentType: 'agent-session',
      entityId: 'ses_1',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const state = makeLookupState({
      agentStatusByPaneKey: new Map(),
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      unifiedTabsByWorktree: {
        'wt-local': [chatTab('own-chat-tab')],
        [personWorkspaceKey({ folderWorkspaceId: 'home', botId: 'bot-1', accountId: 'acct-1' })]: [
          chatTab('their-chat-tab')
        ]
      }
    })

    expect(findAiVaultSessionOpenTabs(state, session).agentSessionTabIds).toEqual(['own-chat-tab'])
  })
})

describe('closeAiVaultSessionTabs', () => {
  it('closes only the matching leaf of a mounted split tab and never closes the whole tab', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession({ agent: 'codex' })
    const leafKeep = '44444444-4444-4444-8444-444444444444'
    const leafDelete = '55555555-5555-4555-8555-555555555555'
    const paneKeyDelete = makePaneKey('tab-split', leafDelete)
    getStoreState.mockReturnValue({
      agentStatusByPaneKey: new Map([
        [
          paneKeyDelete,
          {
            paneKey: paneKeyDelete,
            worktreeId: 'wt-local',
            tabId: 'tab-split',
            agentType: 'codex',
            providerSession: { key: 'session_id', id: session.sessionId }
          }
        ]
      ]),
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: { 'wt-local': [{ id: 'tab-split', ptyId: 'pty-keep' }] },
      terminalLayoutsByTabId: {
        'tab-split': {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: leafKeep },
            second: { type: 'leaf', leafId: leafDelete }
          },
          ptyIdsByLeafId: { [leafKeep]: 'pty-keep', [leafDelete]: 'pty-delete' }
        }
      },
      unifiedTabsByWorktree: {}
    })

    const mountedCloseLeaf = vi.fn(() => true)
    const unregister = registerMountedTerminalLeafCloser('tab-split', mountedCloseLeaf)
    try {
      expect(closeAiVaultSessionTabs(session)).toBe(1)
    } finally {
      unregister()
    }

    expect(mountedCloseLeaf).toHaveBeenCalledTimes(1)
    expect(mountedCloseLeaf).toHaveBeenCalledWith(leafDelete)
    expect(closeTerminalTab).not.toHaveBeenCalled()
    expect(startTerminalTabProviderRetirement).not.toHaveBeenCalled()
  })

  it('closes only the matching leaf and PTY of an unmounted split tab while keeping its sibling intact', () => {
    resolveStructuredAgentSessionOwner.mockReturnValue(LOCAL_EXECUTION_HOST_ID)
    const session = makeSession({ agent: 'codex' })
    const leafKeep = '44444444-4444-4444-8444-444444444444'
    const leafDelete = '55555555-5555-4555-8555-555555555555'
    const paneKeyDelete = makePaneKey('tab-split', leafDelete)
    const suppressPtyExit = vi.fn()
    const setCacheTimerStartedAt = vi.fn()
    const retireAgentPaneAuthority = vi.fn()
    const clearTabPtyId = vi.fn()
    const clearTabLaunchAgent = vi.fn()
    const updateTabTitle = vi.fn()
    const currentLayout: TerminalLayoutSnapshot = {
      root: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', leafId: leafKeep },
        second: { type: 'leaf', leafId: leafDelete }
      },
      activeLeafId: leafDelete,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafKeep]: 'pty-keep', [leafDelete]: 'pty-delete' }
    }
    const setTabLayout = vi.fn()
    const storeState = {
      agentStatusByPaneKey: new Map([
        [
          paneKeyDelete,
          {
            paneKey: paneKeyDelete,
            worktreeId: 'wt-local',
            tabId: 'tab-split',
            agentType: 'codex',
            providerSession: { key: 'session_id', id: session.sessionId }
          }
        ]
      ]),
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: { 'wt-local': [{ id: 'tab-split', ptyId: 'pty-keep' }] },
      unifiedTabsByWorktree: {},
      ptyIdsByTabId: { 'tab-split': ['pty-keep', 'pty-delete'] },
      terminalLayoutsByTabId: { 'tab-split': currentLayout },
      lastKnownRelayPtyIdByTabId: {},
      deferredSshSessionIdsByTabId: {},
      pendingReconnectPtyIdByTabId: {},
      runtimePaneTitlesByTabId: {},
      worktreesByRepo: {
        'repo-1': [{ id: 'wt-local', repoId: 'repo-1', path: '/repo' }]
      },
      folderWorkspaces: [],
      repos: [{ id: 'repo-1', path: '/repo' }],
      suppressPtyExit,
      setCacheTimerStartedAt,
      retireAgentPaneAuthority,
      clearTabPtyId,
      clearTabLaunchAgent,
      setTabLayout,
      updateTabTitle
    }
    getStoreState.mockReturnValue(storeState)
    sendLayoutCommandToOwner.mockReturnValue(true)

    expect(closeAiVaultSessionTabs(session)).toBe(1)

    expect(closeTerminalTab).not.toHaveBeenCalled()
    expect(suppressPtyExit).toHaveBeenCalledWith('pty-delete')
    expect(startTerminalTabProviderRetirement).toHaveBeenCalledTimes(1)
    expect(startTerminalTabProviderRetirement.mock.calls[0][0].retirementPlan).toMatchObject({
      tabId: 'tab-split',
      ptyIds: ['pty-delete'],
      localOrSshPtyIds: ['pty-delete'],
      runtimeTerminals: []
    })
    expect(sendLayoutCommandToOwner).toHaveBeenCalledWith(
      'wt-local',
      { type: 'closePane', tabId: 'tab-split', leafId: leafDelete },
      expect.any(Object)
    )
    expect(commitTerminalSurfaceClose).not.toHaveBeenCalled()
    expect(retireAgentPaneAuthority).toHaveBeenCalledWith(paneKeyDelete)
    expect(clearTabPtyId).toHaveBeenCalledWith('tab-split', 'pty-delete')
    expect(setTabLayout).toHaveBeenCalledWith(
      'tab-split',
      expect.objectContaining({
        root: { type: 'leaf', leafId: leafKeep },
        activeLeafId: leafKeep,
        ptyIdsByLeafId: { [leafKeep]: 'pty-keep' }
      })
    )
  })

  it('closes only the matching leaf and remote runtime terminal of an unmounted remote split tab', () => {
    sendLayoutCommandToOwner.mockReturnValue(false)
    resolveStructuredAgentSessionOwner.mockReturnValue('runtime:env-1')
    const session = makeSession({
      agent: 'codex',
      executionHostId: 'runtime:env-1'
    })
    const leafKeep = '44444444-4444-4444-8444-444444444444'
    const leafDelete = '55555555-5555-4555-8555-555555555555'
    const paneKeyDelete = makePaneKey('tab-remote-split', leafDelete)
    const ptyKeep = 'remote:env-1@@term-keep'
    const ptyDelete = 'remote:env-1@@term-delete'
    const suppressPtyExit = vi.fn()
    const setCacheTimerStartedAt = vi.fn()
    const retireAgentPaneAuthority = vi.fn()
    const clearTabPtyId = vi.fn()
    const clearTabLaunchAgent = vi.fn()
    const updateTabTitle = vi.fn()
    let currentLayout: TerminalLayoutSnapshot = {
      root: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', leafId: leafKeep },
        second: { type: 'leaf', leafId: leafDelete }
      },
      activeLeafId: leafDelete,
      expandedLeafId: null,
      ptyIdsByLeafId: { [leafKeep]: ptyKeep, [leafDelete]: ptyDelete }
    }
    const setTabLayout = vi.fn((_tabId: string, next: TerminalLayoutSnapshot) => {
      currentLayout = next
    })
    getStoreState.mockReturnValue({
      agentStatusByPaneKey: new Map([
        [
          paneKeyDelete,
          {
            paneKey: paneKeyDelete,
            worktreeId: 'wt-remote',
            tabId: 'tab-remote-split',
            agentType: 'codex',
            providerSession: { key: 'session_id', id: session.sessionId }
          }
        ]
      ]),
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: { 'wt-remote': [{ id: 'tab-remote-split', ptyId: ptyKeep }] },
      unifiedTabsByWorktree: {},
      ptyIdsByTabId: { 'tab-remote-split': [ptyKeep, ptyDelete] },
      get terminalLayoutsByTabId() {
        return { 'tab-remote-split': currentLayout }
      },
      lastKnownRelayPtyIdByTabId: {},
      deferredSshSessionIdsByTabId: {},
      pendingReconnectPtyIdByTabId: {},
      runtimePaneTitlesByTabId: {},
      worktreesByRepo: {
        'repo-r': [
          {
            id: 'wt-remote',
            repoId: 'repo-r',
            path: '/remote/repo',
            runtimeOwnerEnvironmentId: 'env-1'
          }
        ]
      },
      folderWorkspaces: [],
      repos: [{ id: 'repo-r', path: '/remote/repo', runtimeOwnerEnvironmentId: 'env-1' }],
      suppressPtyExit,
      setCacheTimerStartedAt,
      retireAgentPaneAuthority,
      clearTabPtyId,
      clearTabLaunchAgent,
      setTabLayout,
      updateTabTitle
    })

    expect(closeAiVaultSessionTabs(session)).toBe(1)

    expect(closeTerminalTab).not.toHaveBeenCalled()
    expect(startTerminalTabProviderRetirement).toHaveBeenCalledTimes(1)
    expect(startTerminalTabProviderRetirement.mock.calls[0][0].retirementPlan).toMatchObject({
      tabId: 'tab-remote-split',
      ptyIds: [ptyDelete],
      localOrSshPtyIds: [],
      runtimeTerminals: [{ ptyId: ptyDelete, environmentId: 'env-1', handle: 'term-delete' }]
    })
    expect(currentLayout).toMatchObject({
      root: { type: 'leaf', leafId: leafKeep },
      activeLeafId: leafKeep,
      ptyIdsByLeafId: { [leafKeep]: ptyKeep }
    })
  })
})

describe('executeAiVaultSessionDeleteWithTabClose', () => {
  it('never closes open surfaces when delete fails or an older host rejects the agent', async () => {
    const closeTabs = vi.fn(() => 1)
    const waitForRelease = vi.fn(async () => {})
    const session = makeSession({ agent: 'codex' })

    expect(
      await executeAiVaultSessionDeleteWithTabClose({
        session,
        closeTabs,
        waitForRelease,
        requestDelete: async () => ({
          outcome: 'rejected',
          agent: 'codex',
          reason: 'unsupported-agent'
        })
      })
    ).toEqual({
      outcome: 'rejected',
      agent: 'codex',
      reason: 'unsupported-agent'
    })

    expect(
      await executeAiVaultSessionDeleteWithTabClose({
        session,
        closeTabs,
        waitForRelease,
        requestDelete: async () => ({
          outcome: 'failed',
          agent: 'codex',
          error: 'CLI error'
        })
      })
    ).toEqual({
      outcome: 'failed',
      agent: 'codex',
      error: 'CLI error'
    })

    expect(closeTabs).not.toHaveBeenCalled()
    expect(waitForRelease).not.toHaveBeenCalled()
  })

  it('deletes first and closes open surfaces only after success', async () => {
    const events: string[] = []
    const session = makeSession({ agent: 'claude' })

    const result = await executeAiVaultSessionDeleteWithTabClose({
      session,
      closeTabs: () => {
        events.push('close')
        return 1
      },
      waitForRelease: async () => {
        events.push('wait')
      },
      requestDelete: async () => {
        events.push('delete')
        return { outcome: 'deleted' }
      }
    })

    expect(result).toEqual({ outcome: 'deleted' })
    expect(events).toEqual(['delete', 'close'])
  })

  it('closes matching surfaces only after session-in-use and retries until Codex releases the lock', async () => {
    const events: string[] = []
    const session = makeSession({ agent: 'codex' })
    let attempt = 0

    const result = await executeAiVaultSessionDeleteWithTabClose({
      session,
      closeTabs: () => {
        events.push('close')
        return attempt === 1 ? 1 : 0
      },
      waitForRelease: async () => {
        events.push('wait')
      },
      requestDelete: async () => {
        attempt += 1
        events.push(`delete:${attempt}`)
        return attempt === 1
          ? { outcome: 'rejected', agent: 'codex', reason: 'session-in-use' }
          : { outcome: 'deleted' }
      },
      maxRetries: 3
    })

    expect(result).toEqual({ outcome: 'deleted' })
    expect(events).toEqual(['delete:1', 'close', 'wait', 'delete:2', 'close'])
  })

  it('stops immediately on session-in-use when no open Orca surface owns the session', async () => {
    const waitForRelease = vi.fn(async () => {})
    const requestDelete = vi.fn(async () => ({
      outcome: 'rejected' as const,
      agent: 'codex' as const,
      reason: 'session-in-use' as const
    }))

    const result = await executeAiVaultSessionDeleteWithTabClose({
      session: makeSession({ agent: 'codex' }),
      closeTabs: () => 0,
      waitForRelease,
      requestDelete,
      maxRetries: 3
    })

    expect(result).toEqual({ outcome: 'rejected', agent: 'codex', reason: 'session-in-use' })
    expect(requestDelete).toHaveBeenCalledTimes(1)
    expect(waitForRelease).not.toHaveBeenCalled()
  })
})
