import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { Bot } from '#shared/bot-types'
import { collectBotLiveWorkingRows } from '#shared/bots/items/bot-item-live-working'
import { handedAgentRows } from '#shared/bots/work/bot-activity-handed-agents'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { attachRuntimeWorktreeAgentRows } from '../../runtime/workspaces/process-listing/runtime-worktree-agent-rows'
import { collectRuntimeWorktreeAgentSources } from '../../runtime/workspaces/process-listing/runtime-worktree-agent-sources'
import { readPairedHandedAgents } from './bot-paired-handed-agents'

const NOW = 1_700_000_000_000

function makeSummary(
  worktreeId: string,
  homeKey: ReturnType<typeof folderWorkspaceKey>
): RuntimeWorktreePsSummary {
  return {
    worktreeId,
    repoId: 'repo-1',
    repo: 'repo',
    path: '/repo/wt',
    branch: 'main',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    crossStoreParent: {
      childWorkspaceKey: `worktree:${worktreeId}`,
      childInstanceId: 'inst-child',
      parent: {
        installationId: 'install-local',
        workspaceKey: homeKey,
        instanceId: 'inst-home'
      },
      origin: 'manual',
      capture: { source: 'bot-hand-over', confidence: 'explicit' },
      createdAt: NOW - 60_000
    },
    displayName: 'wt',
    workspaceStatus: 'active',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 1,
    hasAttachedPty: true,
    lastOutputAt: null,
    preview: '',
    status: 'active',
    agents: []
  }
}

describe('readPairedHandedAgents claudeTaskWakeupPending propagation', () => {
  it('preserves claudeTaskWakeupPending through worktree.ps projection and paired reader so awaiting agents stay in In progress', async () => {
    const worktreeId = 'repo::/paired/wt'
    const folderWorkspaceId = 'folder-bot-a'
    const homeKey = folderWorkspaceKey(folderWorkspaceId)

    const wakeupHook: AgentStatusIpcPayload = {
      paneKey: 'tab-1:leaf-wakeup',
      tabId: 'tab-1',
      worktreeId,
      connectionId: null,
      state: 'working',
      workingMode: 'monitoring',
      agentType: 'claude',
      prompt: 'Waiting on paired Claude task wake-up',
      mainAgent: { state: 'done', stateStartedAt: NOW - 4_000 },
      claudeTaskWakeupPending: 'notification',
      stateStartedAt: NOW - 10_000,
      receivedAt: NOW - 2_000,
      evidenceObservedAt: NOW - 2_000
    }
    const leadDoneHook: AgentStatusIpcPayload = {
      paneKey: 'tab-2:leaf-done',
      tabId: 'tab-2',
      worktreeId,
      connectionId: null,
      state: 'working',
      workingMode: 'monitoring',
      agentType: 'claude',
      prompt: 'Background shell after lead finished',
      mainAgent: { state: 'done', stateStartedAt: NOW - 5_000 },
      stateStartedAt: NOW - 12_000,
      receivedAt: NOW - 3_000,
      evidenceObservedAt: NOW - 3_000
    }

    const rowSources = collectRuntimeWorktreeAgentSources({
      hookSnapshots: [wakeupHook, leadDoneHook],
      mirroredWorktreeIdByTabId: new Map(),
      connectedPtyEvidence: {
        tabIds: new Set(['tab-1', 'tab-2']),
        paneKeys: new Set(['tab-1:leaf-wakeup', 'tab-2:leaf-done']),
        ptyIdByTerminalHandle: new Map(),
        terminalHandleByPaneKey: new Map()
      },
      screenMayHoldDialog: () => false
    })

    const summary = makeSummary(worktreeId, homeKey)
    const summaries = new Map([[worktreeId, summary]])
    attachRuntimeWorktreeAgentRows({
      summaries,
      rowSources,
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: undefined,
      getSummary: (id) => summaries.get(id) ?? null
    })

    expect(
      summary.agents.map((agent) => [agent.paneKey, agent.claudeTaskWakeupPending ?? null])
    ).toEqual([
      ['tab-2:leaf-done', null],
      ['tab-1:leaf-wakeup', 'notification']
    ])

    const runtime = {
      parts: {
        bots: {
          records: {
            update: async () => undefined
          }
        },
        orchestration: {
          callOrchestrationWorkerServer: async () => ({ worktrees: [summary] })
        }
      }
    } as unknown as Parameters<typeof readPairedHandedAgents>[0]

    const bot = {
      id: 'bot-a',
      name: 'Ops Bot',
      hostId: 'local' as const,
      agent: 'codex',
      folderWorkspaceId,
      chatSessionId: 'bot-a-home',
      handedPairedWorkspaces: [{ environmentId: 'env-paired-1', worktreeId }]
    } as unknown as Bot

    const observed = await readPairedHandedAgents(runtime, bot, NOW)
    expect(
      observed.map((agent) => [agent.paneKey, agent.entry.claudeTaskWakeupPending ?? null])
    ).toEqual([
      ['tab-2:leaf-done', null],
      ['tab-1:leaf-wakeup', 'notification']
    ])

    const workerRows = handedAgentRows(observed, NOW)
    const liveRows = collectBotLiveWorkingRows({
      bot,
      workingItems: [],
      activity: { workers: workerRows, inProgress: [] },
      sessions: [],
      now: NOW
    })

    expect(liveRows.map((row) => [row.kind, row.title])).toEqual([
      ['worker', 'Waiting on paired Claude task wake-up']
    ])
  })
})
