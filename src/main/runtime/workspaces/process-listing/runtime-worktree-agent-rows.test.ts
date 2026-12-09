import { expect, it } from 'vitest'
import { attachRuntimeWorktreeAgentRows } from './runtime-worktree-agent-rows'
import type { RuntimeWorktreeAgentSource } from './runtime-worktree-agent-source'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'

const LOCAL = testOrcaSessionId('1b6f0c52-4d8e-4a71-9e3b-7c2d5f8a0e14')
const REMOTE = testOrcaSessionId('2c7a1d63-5e9f-4b82-8f4c-8d3e6a9b1f25')

function chatSource(sessionId: string, connectionId: string | null): RuntimeWorktreeAgentSource {
  return {
    paneKey: `pane-${sessionId}`,
    tabId: structuredAgentSessionTabId(sessionId),
    connectionId,
    worktreeId: 'wt',
    state: 'blocked',
    agentType: 'claude',
    prompt: '',
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: 1,
    updatedAt: 1,
    structuredHost: 'owned'
  }
}

it("reads a pending approval only for this host's chats", () => {
  const summary: RuntimeWorktreePsSummary = {
    worktreeId: 'wt',
    repoId: 'repo',
    repo: 'repo',
    path: '/workspace',
    branch: 'main',
    isArchived: false,
    isMainWorktree: true,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'Workspace',
    workspaceStatus: '',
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
    liveTerminalCount: 0,
    hasAttachedPty: false,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: []
  }
  const summaries = new Map([['wt', summary]])
  attachRuntimeWorktreeAgentRows({
    summaries,
    rowSources: new Map(
      [chatSource(LOCAL, null), chatSource(REMOTE, 'ssh-1')].map((s) => [s.paneKey, s])
    ),
    terminalTitleEvidenceByRow: new Map(),
    orchestrationByPaneKey: null,
    getSummary: (id) => summaries.get(id) ?? null,
    pendingApproval: () => ({ tool: 'Bash', summary: 'make', requestedAt: 1 })
  })
  expect(summary.agents.map((row) => [row.paneKey, row.pendingApproval?.summary])).toEqual([
    [`pane-${LOCAL}`, 'make'],
    [`pane-${REMOTE}`, undefined]
  ])
})
