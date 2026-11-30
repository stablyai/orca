import { expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  buildAiVaultOriginalPaneIndex,
  findOriginalAiVaultSessionPaneInIndex
} from './ai-vault-original-pane-index'
import type { OriginalPaneState } from './ai-vault-original-pane'

it('reuses an exact conversation only on its execution host, never a matching prompt', () => {
  const leafId = '00000000-0000-4000-8000-000000000001'
  const worktreesByRepo: NonNullable<OriginalPaneState['worktreesByRepo']> = {}
  const state: OriginalPaneState = {
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: {},
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    worktreesByRepo,
    repos: [
      { id: 'local-repo', executionHostId: 'local' },
      { id: 'remote-repo', executionHostId: 'runtime:remote' }
    ]
  }
  for (const repoId of ['local-repo', 'remote-repo']) {
    const tabId = repoId === 'remote-repo' ? `web-terminal-${repoId}-tab` : `${repoId}-tab`
    const worktreeId = `${repoId}:/project`
    const paneKey = `${tabId}:${leafId}`
    worktreesByRepo[repoId] = [{ id: worktreeId, repoId }]
    state.tabsByWorktree[worktreeId] = [
      {
        id: tabId,
        worktreeId,
        title: 'Codex',
        customTitle: null,
        color: null,
        ptyId: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    state.terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null
    }
    state.sleepingAgentSessionsByPaneKey[paneKey] = {
      paneKey,
      worktreeId,
      agent: 'codex',
      providerSession: {
        key: 'session_id',
        id: 'same-session-id',
        transcriptPath: '/account-a/sessions/rollout.jsonl'
      },
      prompt: '',
      state: 'done',
      capturedAt: 1,
      updatedAt: 1
    }
  }
  const session = {
    agent: 'codex' as const,
    sessionId: 'same-session-id',
    title: 'Identical prompt that does not prove session ownership',
    previewMessages: []
  }
  const index = buildAiVaultOriginalPaneIndex(state)
  expect(
    findOriginalAiVaultSessionPaneInIndex(index, session, {
      executionHostId: 'runtime:remote'
    })
  ).toEqual({
    paneKey: 'web-terminal-remote-repo-tab:00000000-0000-4000-8000-000000000001',
    tabId: 'web-terminal-remote-repo-tab',
    leafId: '00000000-0000-4000-8000-000000000001',
    worktreeId: 'remote-repo:/project'
  })
  expect(
    findOriginalAiVaultSessionPaneInIndex(index, session, {
      executionHostId: 'runtime:remote',
      paneKey: 'remote-repo-tab:00000000-0000-4000-8000-000000000001'
    })?.paneKey
  ).toBe('web-terminal-remote-repo-tab:00000000-0000-4000-8000-000000000001')
  expect(
    findOriginalAiVaultSessionPaneInIndex(index, session, {
      executionHostId: 'runtime:unrelated'
    })
  ).toBeNull()
  expect(
    findOriginalAiVaultSessionPaneInIndex(index, session, {
      executionHostId: 'runtime:remote',
      paneKey: 'local-repo-tab:00000000-0000-4000-8000-000000000001'
    })
  ).toBeNull()
  expect(
    findOriginalAiVaultSessionPaneInIndex(index, session, {
      executionHostId: 'local',
      transcriptPath: '/account-b/sessions/rollout.jsonl'
    })
  ).toBeNull()
  expect(
    findOriginalAiVaultSessionPaneInIndex(index, session, {
      executionHostId: 'local',
      transcriptPath: '/account-a/sessions/rollout.jsonl'
    })?.worktreeId
  ).toBe('local-repo:/project')
  const promptOnlyIndex = buildAiVaultOriginalPaneIndex({
    ...state,
    sleepingAgentSessionsByPaneKey: {},
    agentStatusByPaneKey: acceptedAgentStatuses([
      [
        'local-repo-tab:00000000-0000-4000-8000-000000000001',
        {
          paneKey: 'local-repo-tab:00000000-0000-4000-8000-000000000001',
          agentType: 'codex',
          prompt: session.title,
          state: 'done',
          stateHistory: [],
          updatedAt: 1,
          stateStartedAt: 1
        }
      ]
    ])
  })
  expect(
    findOriginalAiVaultSessionPaneInIndex(promptOnlyIndex, session, {
      executionHostId: 'local'
    })
  ).toBeNull()
})
