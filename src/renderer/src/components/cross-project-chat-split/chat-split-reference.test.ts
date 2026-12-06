import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  parseChatSplitState,
  resolveChatSplitTab,
  type ChatSplitReference
} from './chat-split-reference'

const reference: ChatSplitReference = {
  worktreeId: 'repo-a::D:/projects/a',
  tabId: 'tab-a',
  sessionId: 'session-a',
  executionHostId: LOCAL_EXECUTION_HOST_ID
}

describe('persisted cross-project chat identity', () => {
  it('resolves a terminal only on its recorded host and with its original backing record', () => {
    const tab: Tab = {
      id: reference.tabId,
      entityId: reference.sessionId,
      worktreeId: reference.worktreeId,
      groupId: 'terminal-group',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      contentType: 'terminal',
      label: 'CLI',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const state = {
      unifiedTabsByWorktree: { [reference.worktreeId]: [tab] },
      tabsByWorktree: { [reference.worktreeId]: [{ id: reference.sessionId }] },
      groupsByWorktree: {
        [reference.worktreeId]: [
          { id: tab.groupId, worktreeId: tab.worktreeId, activeTabId: tab.id, tabOrder: [tab.id] }
        ]
      }
    }
    expect(resolveChatSplitTab(state, reference)).toBe(tab)
    const sshHost: ExecutionHostId = 'ssh:terminal-host'
    const sshTab = { ...tab, executionHostId: sshHost }
    const sshState = {
      ...state,
      unifiedTabsByWorktree: { [reference.worktreeId]: [sshTab] }
    }
    expect(resolveChatSplitTab(sshState, { ...reference, executionHostId: sshHost })).toBe(sshTab)
    expect(resolveChatSplitTab(sshState, reference)).toBeNull()
    expect(resolveChatSplitTab({ ...state, tabsByWorktree: {} }, reference)).toBeNull()
    expect(
      resolveChatSplitTab(state, { ...reference, executionHostId: 'runtime:other-host' })
    ).toBeNull()
    expect(resolveChatSplitTab(state, { ...reference, sessionId: 'other-pty' })).toBeNull()
  })

  it('round trips qualified references and rejects malformed or future storage', () => {
    const saved = {
      version: 1,
      enabled: true,
      direction: 'horizontal',
      ratio: 0.4,
      focusedPane: 1,
      panes: [
        reference,
        {
          ...reference,
          worktreeId: 'repo-b::D:/projects/b',
          tabId: 'tab-b',
          sessionId: 'session-b'
        }
      ]
    }
    const migrated = parseChatSplitState(JSON.stringify(saved))
    expect(migrated).toEqual({
      version: 2,
      enabled: true,
      focusedPane: 'pane-1',
      panes: [
        { id: 'pane-0', reference: saved.panes[0] },
        { id: 'pane-1', reference: saved.panes[1] }
      ],
      layout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.4,
        first: { type: 'leaf', groupId: 'pane-0' },
        second: { type: 'leaf', groupId: 'pane-1' }
      }
    })
    expect(parseChatSplitState(JSON.stringify({ ...saved, version: 3 }))).toBeNull()
    expect(
      parseChatSplitState(JSON.stringify({ ...saved, panes: [reference, reference] }))
    ).toBeNull()
    expect(parseChatSplitState('{')).toBeNull()
    expect(
      parseChatSplitState(
        JSON.stringify({
          ...saved,
          panes: [{ ...reference, executionHostId: 'unknown-owner' }, null]
        })
      )
    ).toBeNull()
    expect(parseChatSplitState(JSON.stringify({ ...saved, ratio: 4 }))?.layout).toMatchObject({
      ratio: 0.85
    })
  })

  it('round trips four exact pane identities and refuses mismatched or repeated layout leaves', () => {
    const panes = ['a', 'b', 'c', 'd'].map((id) => ({
      id,
      reference: {
        ...reference,
        worktreeId: `repo-${id}`,
        tabId: `tab-${id}`,
        sessionId: `session-${id}`
      }
    }))
    const saved = {
      version: 2,
      enabled: true,
      focusedPane: 'c',
      panes,
      layout: {
        type: 'split',
        direction: 'vertical',
        ratio: 0.6,
        first: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.4,
          first: { type: 'leaf', groupId: 'a' },
          second: { type: 'leaf', groupId: 'b' }
        },
        second: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.7,
          first: { type: 'leaf', groupId: 'c' },
          second: { type: 'leaf', groupId: 'd' }
        }
      }
    }
    expect(parseChatSplitState(JSON.stringify(saved))).toEqual(saved)
    expect(parseChatSplitState(JSON.stringify({ ...saved, focusedPane: 'missing' }))).toBeNull()
    expect(
      parseChatSplitState(JSON.stringify({ ...saved, panes: [...panes, { ...panes[0], id: 'e' }] }))
    ).toBeNull()
    expect(
      parseChatSplitState(
        JSON.stringify({ ...saved, panes: panes.map((pane) => ({ ...pane, reference })) })
      )
    ).toBeNull()
    expect(
      parseChatSplitState(
        JSON.stringify({ ...saved, layout: { ...saved.layout, second: saved.layout.first } })
      )
    ).toBeNull()
    expect(
      parseChatSplitState(JSON.stringify({ ...saved, layout: { type: 'leaf', groupId: 'a' } }))
    ).toBeNull()
  })

  it('never substitutes a tab from another host or conversation and follows a group move', () => {
    const tab: Tab = {
      id: reference.tabId,
      entityId: reference.sessionId,
      worktreeId: reference.worktreeId,
      groupId: 'moved-group',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      contentType: 'agent-session',
      agentSessionAgent: 'codex',
      label: 'A',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const state = {
      unifiedTabsByWorktree: { [reference.worktreeId]: [tab] },
      groupsByWorktree: {
        [reference.worktreeId]: [
          {
            id: tab.groupId,
            worktreeId: reference.worktreeId,
            activeTabId: null,
            tabOrder: [tab.id]
          }
        ]
      }
    }
    expect(resolveChatSplitTab(state, reference)).toBe(tab)
    const remote: ExecutionHostId = 'runtime:other-host'
    expect(resolveChatSplitTab(state, { ...reference, executionHostId: remote })).toBeNull()
    expect(
      resolveChatSplitTab(state, { ...reference, sessionId: 'different-conversation' })
    ).toBeNull()
    expect(resolveChatSplitTab({ ...state, groupsByWorktree: {} }, reference)).toBeNull()
    const unsupported: ExecutionHostId = 'ssh:unserved-host'
    expect(
      resolveChatSplitTab(
        {
          ...state,
          unifiedTabsByWorktree: {
            [reference.worktreeId]: [{ ...tab, executionHostId: unsupported }]
          }
        },
        { ...reference, executionHostId: unsupported }
      )
    ).toBeNull()
  })
})
