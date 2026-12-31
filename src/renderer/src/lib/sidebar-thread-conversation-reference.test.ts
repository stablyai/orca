// @vitest-environment happy-dom

import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { CONVERSATION_REFERENCE_DRAG_TYPE } from '#shared/conversation-reference'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '#shared/worktree/types'
import type { SidebarThread } from '@/components/sidebar/threads/thread-record'
import {
  focusedConversationReferenceComposer,
  registerConversationReferenceComposer
} from '@/components/native-chat/conversation-reference-insertion'
import { useAppStore } from '@/store'
import {
  canReferenceSidebarThread,
  sidebarThreadConversationReference,
  startSidebarThreadReferenceDrag
} from './sidebar-thread-conversation-reference'

function makeWorktree(id: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: '/repo/wt-1',
    head: 'abc123',
    branch: 'main',
    displayName: 'wt-1',
    isMainWorktree: false,
    isBare: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1000,
    hostId: 'local'
  }
}

function makeThread(overrides: Partial<SidebarThread> = {}): SidebarThread {
  const worktreeId = overrides.worktree?.id ?? 'wt-1'
  return {
    paneKey: 'chat:sess-open-1',
    paneTitle: 'Open chat title',
    worktree: makeWorktree(worktreeId),
    repo: null,
    tab: {
      id: 'tab-1',
      worktreeId,
      createdAt: 1000,
      ptyId: null,
      title: 'Open chat title',
      customTitle: null,
      color: null,
      sortOrder: 0
    },
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: 1000,
    latestEvent: null,
    events: [],
    unread: false,
    ...overrides
  }
}

function makeDragEvent(target: EventTarget = document.createElement('div')) {
  const store = new Map<string, string>()
  const dataTransfer = {
    effectAllowed: 'uninitialized',
    setData: vi.fn((type: string, value: string) => {
      store.set(type, value)
    }),
    getData: (type: string) => store.get(type) ?? ''
  }
  const stopPropagation = vi.fn()
  const preventDefault = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unit test stub only supplies fields read by startSidebarThreadReferenceDrag
  const event = {
    target,
    dataTransfer,
    stopPropagation,
    preventDefault
  } as unknown as React.DragEvent<HTMLElement>
  return { event, dataTransfer, store, stopPropagation, preventDefault }
}

const initialUnifiedTabs = useAppStore.getState().unifiedTabsByWorktree

afterEach(() => {
  useAppStore.setState({
    unifiedTabsByWorktree: initialUnifiedTabs
  })
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('sidebarThreadConversationReference', () => {
  it('resolves an open structured chat thread using its live tab owner', () => {
    const liveTab: Tab = {
      id: 'tab-1',
      entityId: 'sess-open-1',
      worktreeId: 'wt-1',
      groupId: 'g-1',
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      executionHostId: 'runtime:wsl-ubuntu',
      label: 'Open chat title',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1000
    }
    useAppStore.setState({
      unifiedTabsByWorktree: {
        'wt-1': [liveTab]
      }
    })
    const thread = makeThread()
    expect(canReferenceSidebarThread(thread)).toBe(true)
    expect(sidebarThreadConversationReference(thread, 'Custom shown title')).toEqual({
      source: { kind: 'structured', sessionId: 'sess-open-1', workspaceId: 'wt-1' },
      title: 'Custom shown title',
      executionHostId: 'runtime:wsl-ubuntu'
    })
  })

  it('resolves a closed saved structured chat thread using saved.chat and saved.host', () => {
    const thread = makeThread({
      paneKey: 'history:saved-key',
      paneTitle: 'Saved structured chat',
      saved: {
        key: 'saved-key',
        host: 'runtime:remote-dev',
        workspace: 'wt-closed',
        agent: 'codex',
        title: 'Saved structured chat',
        at: 2000,
        chat: 'sess-closed-1',
        provider: null,
        pane: 'chat:sess-closed-1'
      }
    })
    expect(canReferenceSidebarThread(thread)).toBe(true)
    expect(sidebarThreadConversationReference(thread)).toEqual({
      source: { kind: 'structured', sessionId: 'sess-closed-1', workspaceId: 'wt-closed' },
      title: 'Saved structured chat',
      executionHostId: 'runtime:remote-dev'
    })
  })

  it('resolves open and saved CLI transcript threads', () => {
    const cliEntry: AgentStatusEntry = {
      state: 'done',
      prompt: 'Fix tests',
      updatedAt: 1000,
      stateStartedAt: 1000,
      paneKey: 'tab-cli:leaf-1',
      stateHistory: [],
      providerSession: { key: 'session_id', id: 'codex-provider-1', cwd: '/repo/wt-1' }
    }
    const openCli = makeThread({
      paneKey: 'tab-cli:leaf-1',
      paneTitle: 'CLI session',
      agentType: 'codex',
      currentAgentEntry: cliEntry
    })
    expect(sidebarThreadConversationReference(openCli)).toEqual({
      source: { kind: 'transcript', agent: 'codex', sessionId: 'codex-provider-1' },
      title: 'CLI session',
      executionHostId: 'local'
    })

    const savedCli = makeThread({
      paneKey: 'history:cli-key',
      paneTitle: 'Closed CLI session',
      agentType: 'claude',
      saved: {
        key: 'cli-key',
        host: 'runtime:wsl-1',
        workspace: 'wt-1',
        agent: 'claude',
        title: 'Closed CLI session',
        at: 3000,
        chat: null,
        provider: 'claude-provider-9',
        pane: 'tab-cli:leaf-2'
      }
    })
    expect(sidebarThreadConversationReference(savedCli)).toEqual({
      source: { kind: 'transcript', agent: 'claude', sessionId: 'claude-provider-9' },
      title: 'Closed CLI session',
      executionHostId: 'runtime:wsl-1'
    })
  })

  it('excludes plain terminals, subagents, and unbound tabs without a conversation', () => {
    const plain = makeThread({ plainTerminal: true, paneKey: 'shell-tab-1' })
    expect(canReferenceSidebarThread(plain)).toBe(false)

    const subagentByPane = makeThread({
      paneKey: 'chat:sess-open-1\u0000subagent:child-1'
    })
    expect(canReferenceSidebarThread(subagentByPane)).toBe(false)

    const subagentBySource = Object.assign(makeThread(), { rowSource: 'subagent' as const })
    expect(canReferenceSidebarThread(subagentBySource)).toBe(false)

    const tabOnly = makeThread({
      paneKey: 'launch-tab-9',
      saved: {
        key: 'launch-key',
        host: 'local',
        workspace: 'wt-1',
        agent: 'claude',
        title: 'Empty',
        at: 1000,
        chat: null,
        provider: null,
        pane: 'launch-tab-9',
        tabOnly: true
      }
    })
    expect(canReferenceSidebarThread(tabOnly)).toBe(false)
  })

  it('writes conversation reference drag payload with copy effect and stops propagation', () => {
    const thread = makeThread({
      paneKey: 'history:saved-drag',
      paneTitle: 'Dragged thread',
      saved: {
        key: 'saved-drag',
        host: 'local',
        workspace: 'wt-1',
        agent: 'claude',
        title: 'Dragged thread',
        at: 1000,
        chat: 'sess-drag-1',
        provider: null,
        pane: 'chat:sess-drag-1'
      }
    })
    const { event, dataTransfer, store, stopPropagation, preventDefault } = makeDragEvent()
    startSidebarThreadReferenceDrag(event, thread, 'Dragged thread')

    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(preventDefault).not.toHaveBeenCalled()
    expect(dataTransfer.effectAllowed).toBe('copy')
    expect(JSON.parse(store.get(CONVERSATION_REFERENCE_DRAG_TYPE) ?? 'null')).toEqual({
      source: { kind: 'structured', sessionId: 'sess-drag-1', workspaceId: 'wt-1' },
      title: 'Dragged thread',
      executionHostId: 'local'
    })
  })

  it('blocks drags starting from row hover controls or unreferenceable rows', () => {
    const thread = makeThread({ plainTerminal: true, paneKey: 'shell-1' })
    const plainDrag = makeDragEvent()
    startSidebarThreadReferenceDrag(plainDrag.event, thread)
    expect(plainDrag.stopPropagation).toHaveBeenCalledTimes(1)
    expect(plainDrag.preventDefault).toHaveBeenCalledTimes(1)
    expect(plainDrag.dataTransfer.setData).not.toHaveBeenCalled()

    const control = document.createElement('button')
    control.setAttribute('data-activity-thread-control', '')
    const savedThread = makeThread({
      saved: {
        key: 'k',
        host: 'local',
        workspace: 'wt-1',
        agent: 'claude',
        title: 'Saved',
        at: 1,
        chat: 'sess-1',
        provider: null,
        pane: 'chat:sess-1'
      }
    })
    const controlDrag = makeDragEvent(control)
    startSidebarThreadReferenceDrag(controlDrag.event, savedThread)
    expect(controlDrag.preventDefault).toHaveBeenCalledTimes(1)
    expect(controlDrag.dataTransfer.setData).not.toHaveBeenCalled()
  })
})

describe('focusedConversationReferenceComposer on Start Page', () => {
  it('targets a visible Start Page composer instead of a background chat composer', () => {
    const startPage = document.createElement('div')
    startPage.setAttribute('data-start-page', '')
    const startComposerEl = document.createElement('div')
    startPage.appendChild(startComposerEl)

    const bgChat = document.createElement('div')
    bgChat.setAttribute('data-native-chat-root', 'true')
    const bgComposerEl = document.createElement('div')
    bgChat.appendChild(bgComposerEl)

    document.body.append(bgChat, startPage)

    const unregisterStart = registerConversationReferenceComposer({
      scope: () => 'start-page-scope',
      input: { current: null },
      element: () => startComposerEl,
      environmentId: () => undefined,
      disabled: () => false,
      composing: () => false
    })
    const unregisterBg = registerConversationReferenceComposer({
      scope: () => 'bg-chat-scope',
      input: { current: null },
      element: () => bgComposerEl,
      environmentId: () => undefined,
      disabled: () => false,
      composing: () => false
    })

    try {
      const focused = focusedConversationReferenceComposer()
      expect('composer' in focused && focused.composer.scope()).toBe('start-page-scope')

      startPage.setAttribute('hidden', '')
      const whenHidden = focusedConversationReferenceComposer()
      expect('refusal' in whenHidden && whenHidden.refusal).toBe('none')
    } finally {
      unregisterStart()
      unregisterBg()
    }
  })
})
