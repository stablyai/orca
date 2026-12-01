import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

const { closeTerminalTab, resolveStructuredAgentSessionOwner, getStoreState } = vi.hoisted(() => ({
  closeTerminalTab: vi.fn(),
  resolveStructuredAgentSessionOwner: vi.fn(),
  getStoreState: vi.fn()
}))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: getStoreState }
}))
vi.mock('@/components/terminal/tab-lifecycle/terminal-tab-actions', () => ({
  closeTerminalTab
}))
vi.mock('@/runtime/native-chat/session-ownership/structured-agent-session-owner', () => ({
  resolveStructuredAgentSessionOwner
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

describe('findAiVaultSessionOpenTabs', () => {
  it('collects all matching terminal tabs on the session host and excludes other hosts', () => {
    resolveStructuredAgentSessionOwner.mockImplementation((_state: unknown, worktreeId: string) =>
      worktreeId === 'wt-remote' ? 'runtime:env-1' : LOCAL_EXECUTION_HOST_ID
    )
    const session = makeSession({ agent: 'opencode2', sessionId: 'ses_1' })
    const leaf1 = '11111111-1111-4111-8111-111111111111'
    const leaf2 = '22222222-2222-4222-8222-222222222222'
    const leaf3 = '33333333-3333-4333-8333-333333333333'
    const paneKey1 = makePaneKey('tab-local-1', leaf1)
    const paneKey2 = makePaneKey('tab-local-2', leaf2)
    const paneKey3 = makePaneKey('tab-remote', leaf3)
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
        ]
      ]),
      agentConversationsByPaneKey: {},
      sleepingAgentSessionsByPaneKey: {},
      tabsByWorktree: {
        'wt-local': [{ id: 'tab-local-1' }, { id: 'tab-local-2' }],
        'wt-remote': [{ id: 'tab-remote' }]
      },
      terminalLayoutsByTabId: {
        'tab-local-1': { root: { type: 'leaf', leafId: leaf1 } },
        'tab-local-2': { root: { type: 'leaf', leafId: leaf2 } },
        'tab-remote': { root: { type: 'leaf', leafId: leaf3 } }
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
      terminalTabIds: ['tab-local-1', 'tab-local-2']
    })

    const closeUnifiedTab = vi.fn()
    getStoreState.mockReturnValue({ ...state, closeUnifiedTab })
    expect(closeAiVaultSessionTabs(session)).toBe(3)
    expect(closeUnifiedTab).toHaveBeenCalledWith('chat-tab-1')
    expect(closeTerminalTab).toHaveBeenCalledWith('tab-local-1', {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true
    })
    expect(closeTerminalTab).toHaveBeenCalledWith('tab-local-2', {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true
    })
  })

  it('closes open tabs before deleting and retries while Codex reports session-in-use', async () => {
    const events: string[] = []
    const session = makeSession({ agent: 'codex' })
    let attempt = 0

    const result = await executeAiVaultSessionDeleteWithTabClose({
      session,
      closeTabs: () => {
        events.push('close')
        return attempt === 0 ? 1 : 0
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
    expect(events).toEqual(['close', 'wait', 'delete:1', 'close', 'wait', 'delete:2'])
  })

  it('skips the release wait when no open tab matched the session', async () => {
    const events: string[] = []
    const result = await executeAiVaultSessionDeleteWithTabClose({
      session: makeSession({ agent: 'opencode2' }),
      closeTabs: () => {
        events.push('close')
        return 0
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
    expect(events).toEqual(['close', 'delete'])
  })
})
