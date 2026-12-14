import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type {
  AgentSenderAssociation,
  AgentSenderPublication
} from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { movedAgentSenderChannels, readAgentSender } from './agent-sender-index'

function makeChatRow(id: string, worktreeId: string): AgentSenderAssociation {
  return {
    identity: `orca_session_id:${id}`,
    paneKey: chatPaneKey(id),
    worktreeId,
    sessionId: id
  }
}

function makeChatTab(id: string, worktreeId: string, label: string): Tab {
  return {
    id: `tab-${id}`,
    entityId: id,
    groupId: 'g-1',
    worktreeId,
    contentType: 'agent-session',
    label,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    isPinned: false,
    isPreview: false,
    executionHostId: 'local'
  }
}

function makePub(revision: number, associations: AgentSenderAssociation[]): AgentSenderPublication {
  return {
    associations,
    principals: [],
    attachments: [],
    revision: { epoch: 'e1', revision }
  }
}

function makeState(
  publications: AppState['agentSenderPublicationsByHost'],
  unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'] = {}
): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal AppState slice covering AgentSenderIndexState inputs.
  return {
    agentSenderPublicationsByHost: publications,
    unifiedTabsByWorktree,
    tabsByWorktree: {},
    repos: [],
    worktreesByRepo: {},
    detectedWorktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    runtimeEnvironments: [],
    runtimeEnvironmentCatalogHydrated: true,
    removedRuntimeEnvironmentIds: [],
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    settings: {},
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null
  } as unknown as AppState
}

describe('agent-sender-index incremental whole-host and lazy chat tab resolution', () => {
  it('applies incremental whole-host diffs and scope shadowing identically to a fresh index', () => {
    const baseRows = Array.from({ length: 40 }, (_, i) => makeChatRow(`s-${i}`, `wt-${i % 4}`))
    const state1 = makeState({ local: { '*': makePub(1, baseRows) } })
    expect(readAgentSender(state1, 'local', 'orca_session_id:s-4')?.sessionId).toBe('s-4')

    // Replace one unshadowed row (s-4 in wt-0) and add a scope shadowing wt-1 at the same time.
    const updatedRow = { ...baseRows[4], paneKey: chatPaneKey('s-4-moved'), sessionId: 's-4-moved' }
    const nextRows = [...baseRows.slice(0, 4), updatedRow, ...baseRows.slice(5)]
    const shadowedRow = makeChatRow('s-1-override', 'wt-1')
    const state2 = makeState({
      local: {
        '*': makePub(2, nextRows),
        'wt-1': makePub(3, [shadowedRow])
      }
    })

    expect(readAgentSender(state2, 'local', 'orca_session_id:s-4')?.sessionId).toBe('s-4-moved')
    expect(readAgentSender(state2, 'local', 'orca_session_id:s-1')).toBeUndefined()
    expect(readAgentSender(state2, 'local', 'orca_session_id:s-5')).toBeUndefined()
    expect(readAgentSender(state2, 'local', 'orca_session_id:s-1-override')?.sessionId).toBe(
      's-1-override'
    )
    expect(readAgentSender(state2, 'local', 'orca_session_id:s-6')?.sessionId).toBe('s-6')

    // Remove the wt-1 scope while also mutating whole-host row 6 -> wt-1 rows from whole-host return.
    const updatedRow6 = { ...baseRows[6], sessionId: 's-6-moved' }
    const state3 = makeState({
      local: {
        '*': makePub(4, [...nextRows.slice(0, 6), updatedRow6, ...nextRows.slice(7)])
      }
    })
    expect(readAgentSender(state3, 'local', 'orca_session_id:s-1')?.sessionId).toBe('s-1')
    expect(readAgentSender(state3, 'local', 'orca_session_id:s-5')?.sessionId).toBe('s-5')
    expect(readAgentSender(state3, 'local', 'orca_session_id:s-1-override')).toBeUndefined()
    expect(readAgentSender(state3, 'local', 'orca_session_id:s-6')?.sessionId).toBe('s-6-moved')

    const moved = movedAgentSenderChannels(state1, state2, [
      `sender\0${JSON.stringify(['local', 'orca_session_id:s-4'])}`,
      `sender\0${JSON.stringify(['local', 'orca_session_id:s-6'])}`
    ])
    expect(moved).toEqual([`sender\0${JSON.stringify(['local', 'orca_session_id:s-4'])}`])
  })

  it('attaches the latest chat tab lazily when unifiedTabsByWorktree changes without losing identity', () => {
    const row = makeChatRow('chat-1', 'wt-0')
    const pubs = { local: { '*': makePub(1, [row]) } }
    const tab1 = makeChatTab('chat-1', 'wt-0', 'Initial Title')
    const tab2 = makeChatTab('chat-1', 'wt-0', 'Renamed Title')

    const state1 = makeState(pubs, { 'wt-0': [tab1] })
    const state2 = makeState(pubs, { 'wt-0': [tab2] })

    expect(readAgentSender(state1, 'local', 'orca_session_id:chat-1')?.tab).toBe(tab1)
    expect(readAgentSender(state2, 'local', 'orca_session_id:chat-1')?.tab).toBe(tab2)
  })
})
