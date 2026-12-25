// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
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
})

it('keeps the saved title when a chat reopens in a newer, still untitled tab', async () => {
  const worktreeId = 'repo::/wt'
  useAppStore.setState({
    repos: [makeRepo('repo', 'Repo', 'local')],
    worktreesByRepo: { repo: [makeWorktree(worktreeId, 'repo', 'main', { hostId: 'local' })] },
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeUnifiedTab({
          id: 'chat',
          entityId: 'chat',
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          worktreeId,
          groupId: 'group',
          executionHostId: 'local',
          label: 'Chat',
          createdAt: 300
        })
      ]
    }
  })
  const inputs = getActivityThreadInputs('all')
  const snapshot = readActivityThreadSnapshot('all', inputs)
  const isBot = () => false
  const live = sidebarThreads(snapshot, inputs.chatNames, 'Neuer Thread', isBot)
  const { result } = renderHook(() =>
    useThreadHistory(live, snapshot.storeData, isBot, snapshot.allThreads)
  )
  const row = result.current.records.get(chatPaneKey('chat'))!
  expect(row).toMatchObject({ title: 'Neuer Thread', at: 300 })

  const named = { ...row, title: 'Question', untitled: undefined, at: 200 }
  await act(() => result.current.replace(row, named))

  expect(result.current.records.get(row.pane)).toMatchObject({ title: 'Question', at: 300 })
  expect(result.current.threads.map((thread) => thread.paneTitle)).toEqual(['Question'])
})
