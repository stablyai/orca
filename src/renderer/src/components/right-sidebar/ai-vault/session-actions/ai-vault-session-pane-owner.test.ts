import { describe, expect, it } from 'vitest'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { createAiVaultSessionWorktreeResolver } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeAgentStatusEntry } from '@/runtime/sync-runtime-graph/testing/sync-runtime-graph-test-harness'
import type { OriginalPaneState } from './ai-vault-original-pane'
import {
  buildAiVaultOriginalPaneIndex,
  findAiVaultSessionPaneOwnerWorkspaceIdInIndex,
  isAiVaultSessionOpenForBulkDelete
} from './ai-vault-original-pane-index'

const PATH = '/work/shared'
const A = folderWorkspaceKey('a')
const B = folderWorkspaceKey('b')
const PROMPT = 'refactor the billing reconciliation job'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_SLEEP = '33333333-3333-4333-8333-333333333333'

const session: AiVaultSession = {
  id: 'claude-session',
  executionHostId: 'local',
  agent: 'claude',
  sessionId: 'provider-b',
  title: PROMPT,
  cwd: PATH,
  branch: null,
  model: null,
  filePath: '/sessions/provider-b.jsonl',
  codexHome: null,
  createdAt: null,
  updatedAt: null,
  modifiedAt: '2026-12-01T00:00:00.000Z',
  messageCount: 1,
  totalTokens: 0,
  previewMessages: [],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: '',
  subagent: null
}

function pane(tabId: string, leafId: string, providerId?: string) {
  const paneKey = `${tabId}:${leafId}`
  return [
    paneKey,
    makeAgentStatusEntry({
      prompt: PROMPT,
      agentType: 'claude',
      paneKey,
      tabId,
      ...(providerId ? { providerSession: { key: 'session_id', id: providerId } } : {})
    })
  ] as const
}

function paneState(exactPanes: boolean): OriginalPaneState {
  return {
    // A's live pane only shares the prompt; with exactPanes, B runs the session live and an older A pane sleeps on it.
    agentStatusByPaneKey: acceptedAgentStatuses([
      pane('tab-a', LEAF_A),
      pane('tab-b', LEAF_B, exactPanes ? 'provider-b' : 'other-provider')
    ]),
    agentConversationsByPaneKey: {},
    sleepingAgentSessionsByPaneKey: exactPanes
      ? {
          [`tab-sleep:${LEAF_SLEEP}`]: {
            paneKey: `tab-sleep:${LEAF_SLEEP}`,
            tabId: 'tab-sleep',
            worktreeId: A,
            agent: 'claude',
            providerSession: { key: 'session_id', id: 'provider-b' },
            prompt: PROMPT,
            state: 'done',
            capturedAt: 1,
            updatedAt: 1
          }
        }
      : {},
    tabsByWorktree: {
      [A]: [makeTab({ id: 'tab-a', worktreeId: A }), makeTab({ id: 'tab-sleep', worktreeId: A })],
      [B]: [makeTab({ id: 'tab-b', worktreeId: B })]
    },
    terminalLayoutsByTabId: {
      'tab-a': {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null
      },
      'tab-sleep': {
        root: { type: 'leaf', leafId: LEAF_SLEEP },
        activeLeafId: LEAF_SLEEP,
        expandedLeafId: null
      },
      'tab-b': {
        root: { type: 'leaf', leafId: LEAF_B },
        activeLeafId: LEAF_B,
        expandedLeafId: null
      }
    }
  }
}

function workspace(id: string) {
  return { id, path: PATH, repoId: `folder-workspace:${id}`, displayName: id }
}

describe('AI Vault shared-path workspace attribution', () => {
  it('protects open copies from bulk deletion only where the session may be open', () => {
    const state = paneState(true)
    const index = buildAiVaultOriginalPaneIndex({
      ...state,
      folderWorkspaces: [
        { id: 'a', projectGroupId: 'group', executionHostId: 'local' },
        { id: 'b', projectGroupId: 'group', executionHostId: 'local' }
      ]
    })
    const remote: AiVaultSession = { ...session, executionHostId: 'runtime:other' }
    expect(isAiVaultSessionOpenForBulkDelete(index, {}, session)).toBe(true)
    expect(isAiVaultSessionOpenForBulkDelete(index, {}, remote)).toBe(false)
    expect(
      isAiVaultSessionOpenForBulkDelete(buildAiVaultOriginalPaneIndex(state), {}, remote)
    ).toBe(true)

    const chat = {
      ...remote,
      title: '',
      sessionId: 'other-provider',
      structuredSession: { workspaceId: A, sessionId: 'chat' }
    }
    const localTab = makeStructuredChatTab({
      id: 'one',
      worktreeId: A,
      entityId: 'chat',
      executionHostId: 'local'
    })
    const remoteTab = { ...localTab, id: 'two', executionHostId: remote.executionHostId }
    expect(isAiVaultSessionOpenForBulkDelete(index, { [A]: [localTab] }, chat)).toBe(false)
    expect(isAiVaultSessionOpenForBulkDelete(index, { [A]: [localTab, remoteTab] }, chat)).toBe(
      true
    )
  })

  it('owns a CLI session by its live exact provider pane regardless of workspace order, never by prompt', () => {
    for (const order of [
      [workspace(A), workspace(B)],
      [workspace(B), workspace(A)]
    ]) {
      const resolve = createAiVaultSessionWorktreeResolver({ repos: [], worktrees: order })
      const exactOwner = findAiVaultSessionPaneOwnerWorkspaceIdInIndex(
        buildAiVaultOriginalPaneIndex(paneState(true)),
        session
      )
      expect(resolve(session, exactOwner)?.worktreeId).toBe(B)

      const promptOnlyOwner = findAiVaultSessionPaneOwnerWorkspaceIdInIndex(
        buildAiVaultOriginalPaneIndex(paneState(false)),
        session
      )
      expect(promptOnlyOwner).toBeNull()
    }
  })
})
