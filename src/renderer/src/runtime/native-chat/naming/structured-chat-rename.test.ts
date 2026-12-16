import { expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { captureStructuredChatRename } from './structured-chat-rename-action'

const remoteChat: Tab = {
  id: 'chat-tab',
  entityId: 'session-1',
  groupId: 'group-1',
  worktreeId: 'repo-1::/remote/feature',
  executionHostId: 'runtime:env-1',
  contentType: 'agent-session',
  agentSessionAgent: 'antigravity',
  label: 'Old name',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

function chatStore(tab: Tab = remoteChat) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: captureStructuredChatRename reads only unifiedTabsByWorktree for a stamped tab.
  let state = {
    unifiedTabsByWorktree: { [tab.worktreeId]: [tab] }
  } as unknown as AppState
  return {
    get: () => state,
    show: (tabs: Tab[]) => {
      state = { ...state, unifiedTabsByWorktree: { [tab.worktreeId]: tabs } }
    }
  }
}

it('canonicalizes WSL runtime host IDs and rejects cross-host or cross-session drift', () => {
  const wslTab: Tab = { ...remoteChat, executionHostId: 'runtime:wsl:Ubuntu' }
  const store = chatStore(wslTab)
  const action = captureStructuredChatRename(store.get, wslTab)

  expect(action.target).toEqual({ kind: 'environment', environmentId: 'wsl:Ubuntu' })
  expect(action.owner).toBe('runtime:wsl%3AUbuntu')
  expect(action.current()).toBe(true)
  expect(action.stopped()).toBeNull()

  store.show([{ ...wslTab, executionHostId: 'runtime:wsl%3AUbuntu' }])
  expect(action.current()).toBe(true)

  store.show([{ ...wslTab, executionHostId: 'runtime:wsl:Debian' }])
  expect(action.current()).toBe(false)
  expect(action.stopped()).toBe('stale-action')

  store.show([{ ...wslTab, entityId: 'session-2' }])
  expect(action.current()).toBe(false)
  expect(action.stopped()).toBe('stale-action')
})

it('keeps rename identity across createdAt and agent updates while superseding older submissions', () => {
  const store = chatStore()
  const first = captureStructuredChatRename(store.get, remoteChat)
  const second = captureStructuredChatRename(store.get, remoteChat)

  store.show([{ ...remoteChat, createdAt: 2, agentSessionAgent: 'claude' }])

  expect(first.current()).toBe(false)
  expect(first.stopped()).toBe('superseded')
  expect(second.current()).toBe(true)
  expect(second.stopped()).toBeNull()
})
