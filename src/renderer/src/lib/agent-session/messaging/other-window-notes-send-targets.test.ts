// Regression test for #88854: prevents a detached preview window from hiding running agent
// sessions owned by the Main Window of the same workspace when sending review annotations.
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { OtherWindowTabOverview } from '#shared/window-ownership/window-ownership-contracts'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { deriveOtherWindowNotesSendTargets } from './other-window-notes-send-targets'

const WS_ID = 'repo-1::/work/repo-1/main'
const OTHER_WS_ID = 'repo-1::/work/repo-1/other'

function makeStatus(
  overrides: Partial<AgentStatusIpcPayload> & { paneKey: string }
): AgentStatusIpcPayload {
  return {
    agentType: 'claude',
    state: 'done',
    prompt: '',
    connectionId: null,
    receivedAt: 1000,
    stateStartedAt: 1000,
    ...overrides
  }
}

describe('deriveOtherWindowNotesSendTargets (#88854)', () => {
  it('lists running structured chat and terminal agents from another window of the same workspace', () => {
    const leafId = '11111111-1111-4111-8111-111111111111'
    const termPaneKey = makePaneKey('term-tab-1', leafId)
    const chatSessionId = 'session-claude-1'
    const otherWindowTabs: OtherWindowTabOverview[] = [
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WS_ID,
        tabId: 'chat-tab-1',
        entityId: chatSessionId,
        groupId: 'group-main',
        contentType: 'agent-session',
        title: 'Claude Session',
        agentSessionAgent: 'claude',
        createdAt: 100
      },
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WS_ID,
        tabId: 'term-tab-1',
        entityId: 'term-tab-1',
        groupId: 'group-main',
        contentType: 'terminal',
        title: 'Claude Terminal',
        createdAt: 110
      },
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WS_ID,
        tabId: 'shell-tab-1',
        entityId: 'shell-tab-1',
        groupId: 'group-main',
        contentType: 'terminal',
        title: 'Plain Shell',
        createdAt: 120
      },
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: OTHER_WS_ID,
        tabId: 'other-ws-chat',
        entityId: 'session-other-ws',
        groupId: 'group-other',
        contentType: 'agent-session',
        title: 'Other Workspace Claude',
        agentSessionAgent: 'claude',
        createdAt: 130
      }
    ]

    const statusSnapshot: AgentStatusIpcPayload[] = [
      makeStatus({ paneKey: termPaneKey, agentType: 'claude', state: 'working' })
    ]

    const targets = deriveOtherWindowNotesSendTargets({
      worktreeId: WS_ID,
      otherWindowTabs,
      statusSnapshot,
      localPaneKeys: new Set(),
      localTabIds: new Set()
    })

    expect(targets).toEqual([
      {
        paneKey: chatPaneKey(chatSessionId),
        tabId: 'chat-tab-1',
        messageTarget: {
          kind: 'structured-session',
          sessionId: chatSessionId,
          otherWindow: { hostId: LOCAL_EXECUTION_HOST_ID, agentSessionAgent: 'claude' }
        },
        agentType: 'claude',
        tabTitle: 'Claude Session',
        status: 'eligible',
        otherWindow: { hostId: LOCAL_EXECUTION_HOST_ID }
      },
      {
        paneKey: termPaneKey,
        tabId: 'term-tab-1',
        messageTarget: { kind: 'terminal', tabId: 'term-tab-1', leafId },
        agentType: 'claude',
        tabTitle: 'Claude Terminal',
        status: 'eligible',
        otherWindow: { hostId: LOCAL_EXECUTION_HOST_ID }
      }
    ])
  })

  it('marks permission-blocked agents as disabled, ignores ended agents, and deduplicates local tabs', () => {
    const blockedChatId = 'session-blocked'
    const endedTermPaneKey = makePaneKey('term-ended', '22222222-2222-4222-8222-222222222222')
    const localChatId = 'session-local'
    const otherWindowTabs: OtherWindowTabOverview[] = [
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WS_ID,
        tabId: 'chat-blocked',
        entityId: blockedChatId,
        groupId: 'group-main',
        contentType: 'agent-session',
        title: 'Blocked Claude',
        agentSessionAgent: 'claude',
        createdAt: 100
      },
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WS_ID,
        tabId: 'term-ended',
        entityId: 'term-ended',
        groupId: 'group-main',
        contentType: 'terminal',
        title: 'Ended Terminal',
        createdAt: 110
      },
      {
        windowKey: 'main',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: WS_ID,
        tabId: 'chat-local',
        entityId: localChatId,
        groupId: 'group-main',
        contentType: 'agent-session',
        title: 'Already Local',
        agentSessionAgent: 'claude',
        createdAt: 120
      }
    ]

    const statusSnapshot: AgentStatusIpcPayload[] = [
      makeStatus({ paneKey: chatPaneKey(blockedChatId), agentType: 'claude', state: 'waiting' }),
      makeStatus({
        paneKey: endedTermPaneKey,
        agentType: 'claude',
        state: 'done',
        agentEnded: true
      })
    ]

    const targets = deriveOtherWindowNotesSendTargets({
      worktreeId: WS_ID,
      otherWindowTabs,
      statusSnapshot,
      localPaneKeys: new Set([chatPaneKey(localChatId)]),
      localTabIds: new Set()
    })

    expect(targets).toHaveLength(1)
    expect(targets[0]).toMatchObject({
      tabId: 'chat-blocked',
      status: 'disabled',
      disabledReason: 'Agent needs permission'
    })
  })
})
