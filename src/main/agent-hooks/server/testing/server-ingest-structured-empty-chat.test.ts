import { describe, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { makeStructuredAgentStatusSubject } from '../../../../shared/agent-status/contracts/agent-status-subject'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import { createSavedStructuredStatusGroup } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-saved-status'
import type { StatusPublication } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-status-feed-deps'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { projectAgentConversationList } from '../../../runtime/agent-conversations/agent-conversation-list'
import { attachRuntimeWorktreeAgentRows } from '../../../runtime/workspaces/process-listing/runtime-worktree-agent-rows'
import { collectRuntimeWorktreePtyAgentSources } from '../../../runtime/workspaces/process-listing/runtime-worktree-pty-agent-sources'
import { AgentHookServer } from '../agent-hook-server'

const CREATED_AT = 1_800_000_000_000
const WORKSPACE_ID = 'folder:empty-chat-ws'
const SESSION_ID = 'session-empty-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const LOCATION = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: WORKSPACE_ID,
  workspaceKind: 'folder'
} as const
const SUBJECT = makeStructuredAgentStatusSubject(LOCATION, SESSION_ID)

function makeEmptySummary(): RuntimeWorktreePsSummary {
  return {
    workspaceKind: 'folder-workspace',
    worktreeId: WORKSPACE_ID,
    repoId: 'group-1',
    hostId: LOCAL_EXECUTION_HOST_ID,
    repo: 'Projects',
    path: '/tmp/empty-chat-ws',
    branch: '',
    isArchived: false,
    isMainWorktree: true,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'Empty chat',
    workspaceStatus: 'todo',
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
}

describe('structured status for chats with no first message', () => {
  it('publishes an idle session-boundary row, preserves its clock while empty, transitions through a turn, resets on clear, and drops on forget', () => {
    const server = new AgentHookServer()

    server.ingestStructuredStatus(
      {
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        agent: 'antigravity',
        status: null,
        latestPrompt: '',
        runtimePermission: null,
        hostExecutionOwned: true,
        updatedAt: CREATED_AT
      },
      SUBJECT
    )
    expect(server.getStatusSnapshot()).toMatchObject([
      {
        paneKey: PANE_KEY,
        worktreeId: WORKSPACE_ID,
        agentType: 'antigravity',
        state: 'done',
        sessionBoundary: true,
        structuredHost: 'owned',
        stateStartedAt: CREATED_AT
      }
    ])
    expect(server.getPublicStatusSnapshotForPane(PANE_KEY)).toMatchObject([
      { paneKey: PANE_KEY, state: 'done', sessionBoundary: true }
    ])

    server.ingestStructuredStatus(
      {
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        agent: 'antigravity',
        status: null,
        latestPrompt: '',
        runtimePermission: null,
        hostExecutionOwned: true,
        updatedAt: CREATED_AT + 60_000
      },
      SUBJECT
    )
    expect(server.getStatusSnapshotForPane(PANE_KEY)[0]).toMatchObject({
      state: 'done',
      sessionBoundary: true,
      stateStartedAt: CREATED_AT
    })

    server.ingestStructuredStatus(
      {
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        agent: 'antigravity',
        status: 'working',
        latestPrompt: 'hello',
        runtimePermission: null,
        hostExecutionOwned: true,
        statusStartedAt: CREATED_AT + 70_000,
        updatedAt: CREATED_AT + 70_000
      },
      SUBJECT
    )
    expect(server.getStatusSnapshotForPane(PANE_KEY)[0]).toMatchObject({
      state: 'working',
      prompt: 'hello'
    })
    expect(server.getStatusSnapshotForPane(PANE_KEY)[0]?.sessionBoundary).toBeUndefined()

    server.ingestStructuredStatus(
      {
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        agent: 'antigravity',
        status: 'idle',
        turnOutcome: 'success',
        latestPrompt: 'hello',
        runtimePermission: null,
        hostExecutionOwned: true,
        statusStartedAt: CREATED_AT + 80_000,
        updatedAt: CREATED_AT + 80_000
      },
      SUBJECT
    )
    expect(server.getStatusSnapshotForPane(PANE_KEY)[0]).toMatchObject({
      state: 'done',
      mainAgent: { state: 'done', outcome: 'success', stateStartedAt: CREATED_AT + 80_000 },
      stateStartedAt: CREATED_AT + 80_000
    })
    expect(server.getStatusSnapshotForPane(PANE_KEY)[0]?.sessionBoundary).toBeUndefined()

    // Clearing back to an empty chat restores sessionBoundary with a new clock and drops the prior turn outcome.
    server.ingestStructuredStatus(
      {
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        agent: 'antigravity',
        status: null,
        latestPrompt: '',
        runtimePermission: null,
        hostExecutionOwned: true,
        updatedAt: CREATED_AT + 90_000
      },
      SUBJECT
    )
    const cleared = server.getStatusSnapshotForPane(PANE_KEY)[0]
    expect(cleared).toMatchObject({
      state: 'done',
      sessionBoundary: true,
      mainAgent: { state: 'done', stateStartedAt: CREATED_AT + 90_000 },
      stateStartedAt: CREATED_AT + 90_000
    })
    expect(cleared?.mainAgent?.outcome).toBeUndefined()

    server.dropStructuredStatus(SUBJECT)
    expect(server.getStatusSnapshot()).toEqual([])
  })

  it('seeds a saved chat without lastTurn into worktree.ps and agent.list as an idle read row', () => {
    const server = new AgentHookServer()
    const published = new Map<string, StatusPublication>()
    const group = createSavedStructuredStatusGroup(
      () => ({
        sessions: new Map(),
        statusSink: () => ({
          withSavedStatusGroup: (visit) => server.withSavedStructuredStatusGroup(visit),
          publish: (summary, subject) => server.ingestStructuredStatus(summary, subject),
          forget: (subject) => server.dropStructuredStatus(subject)
        })
      }),
      published,
      (summary, location, publisher) =>
        publisher?.publish(summary, makeStructuredAgentStatusSubject(location, summary.sessionId)),
      () => {}
    )
    const view = agentSessionConversationView(
      agentSessionRecordFixture({
        sessionId: SESSION_ID,
        provider: 'antigravity',
        location: LOCATION,
        createdAt: CREATED_AT,
        updatedAt: CREATED_AT
      })
    )
    group((publish) => publish(view))

    const sources = new Map(
      collectRuntimeWorktreePtyAgentSources({
        hookSnapshots: server.getStatusSnapshot(),
        mirroredWorktreeIdByTabId: new Map(),
        connectedPtyEvidence: {
          tabIds: new Set(),
          paneKeys: new Set(),
          ptyIdByTerminalHandle: new Map(),
          terminalHandleByPaneKey: new Map()
        },
        chatOrcaSessionId: (id) => id,
        screenMayHoldDialog: () => false
      }).map((source) => [source.paneKey, source])
    )
    const summary = makeEmptySummary()
    attachRuntimeWorktreeAgentRows({
      summaries: new Map([[WORKSPACE_ID, summary]]),
      rowSources: sources,
      terminalTitleEvidenceByRow: new Map(),
      orchestrationByPaneKey: null,
      getSummary: () => summary,
      hostMarks: {
        acknowledgedAgentsByPaneKey: {},
        activityClearedAtByPaneKey: {},
        manuallyUnreadTurnsByPaneKey: {}
      }
    })
    expect(summary.agents).toMatchObject([
      {
        paneKey: PANE_KEY,
        agentType: 'antigravity',
        state: 'done',
        stateStartedAt: CREATED_AT,
        activity: { listed: true, status: 'done', unread: false }
      }
    ])
    expect(
      projectAgentConversationList({
        worktrees: [summary],
        totalCount: 1,
        truncated: false
      }).agents
    ).toMatchObject([
      {
        paneKey: PANE_KEY,
        kind: 'chat',
        agent: 'antigravity',
        state: 'done',
        worktreeId: WORKSPACE_ID
      }
    ])
  })
})
