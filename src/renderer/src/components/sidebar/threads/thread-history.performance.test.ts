// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '@/runtime/native-chat/local-sessions/local-structured-session-owner'
import { useAppStore } from '@/store'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { recordHostSessionTabIdMapping } from '@/runtime/web-session-tabs-sync/identity/tracking-mappings'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import {
  getActivityThreadInputs,
  readActivityThreadSnapshot
} from '../../activity/threads/activity-thread-projection'
import {
  makeRepo,
  makeWorktree
} from '../../activity/threads/activity-thread-projection.test-fixture'
import { sidebarThreads } from './sidebar-threads'
import { useThreadHistory } from './thread-history'

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
  vi.useRealTimers()
})

// #79923 subscribed every active thread to unrelated host tab mappings.
it('does not inspect idle chat records when other tabs change', async () => {
  vi.useFakeTimers()
  const worktreeId = 'repo::/wt'
  const ids = ['first', 'second']
  useAppStore.setState({
    repos: [makeRepo('repo', 'Repo', 'local')],
    worktreesByRepo: { repo: [makeWorktree(worktreeId, 'repo', 'main', { hostId: 'local' })] },
    unifiedTabsByWorktree: {
      [worktreeId]: ['chat', ...ids].map((id) =>
        makeUnifiedTab({
          id,
          entityId: id,
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          worktreeId,
          groupId: 'group',
          executionHostId: 'local',
          label: 'Chat'
        })
      )
    }
  })
  const inputs = getActivityThreadInputs('all')
  const snapshot = readActivityThreadSnapshot('all', inputs)
  const isBot = () => false
  const live = sidebarThreads(snapshot, inputs.chatNames, 'New thread', isBot)
  const { result } = renderHook(() =>
    useThreadHistory(live, snapshot.storeData, isBot, snapshot.allThreads)
  )
  const row = result.current.records.get(chatPaneKey('chat'))!
  let reads = 0
  const idle = {
    ...row,
    get pendingClose() {
      reads++
      return undefined
    }
  }
  await act(() => result.current.replace(row, idle))
  expect(result.current.records.get(row.pane)).toBe(idle)
  const unrelated = (tabId: string) => {
    reads = 0
    act(() => {
      recordHostSessionTabIdMapping({ environmentId: 'other', worktreeId, tabId }, 'host')
    })
    expect(reads).toBe(0)
  }
  unrelated('before')
  const reopened = 'agent-chat-tab-v1-00000000-0000-4000-8000-000000000000'
  const saved = (id: string) => result.current.records.get(chatPaneKey(id))!
  for (const id of ids) {
    const row = saved(id)
    await act(() =>
      result.current.replace(row, {
        ...row,
        pendingClose: { kind: 'chat', tabId: `agent-session:${id}` }
      })
    )
  }
  const confirm = (tabId: string, environmentId: string = LOCAL_STRUCTURED_SESSION_OWNER) =>
    act(() => {
      recordHostSessionTabIdMapping({ environmentId, worktreeId, tabId }, reopened)
    })
  unrelated('during')
  confirm('first', 'other-host')
  expect(saved('first').pendingClose?.kind).toBe('chat')
  confirm('first')
  expect(saved('first').pendingClose).toBeUndefined()
  expect(saved('second').pendingClose?.kind).toBe('chat')
  confirm('second')
  expect(saved('second').pendingClose).toBeUndefined()
  unrelated('after')
})
