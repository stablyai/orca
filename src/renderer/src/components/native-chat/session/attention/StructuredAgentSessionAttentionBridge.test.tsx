// @vitest-environment happy-dom
// A chat worker's finish raises no unread and has no PTY, so it must stamp Recent itself (#50660).
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { notePresence } from '@/attention/agent-auto-ack-presence'
import {
  NO_ACTIVITY_STAMPS,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { StructuredAgentSessionTurnCompletionListener } from '@/runtime/native-chat/status/structured-agent-session-turn-completion-feed'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { StructuredAgentSessionAttentionBridge } from './StructuredAgentSessionAttentionBridge'

const listeners = new Set<StructuredAgentSessionTurnCompletionListener>()
vi.mock('@/runtime/native-chat/status/structured-agent-session-turn-completion-feed', () => ({
  getStructuredAgentSessionTurnCompletionFeed: () => ({
    activate: () => () => {},
    subscribe: (listener: StructuredAgentSessionTurnCompletionListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
}))
// The store stamp is real. Only skip the disk write through Electron.
vi.mock('@/store/slices/worktrees/metadata/worktree-meta-persist', () => ({
  persistWorktreeMeta: async () => {}
}))
// Delivery is the OS notification IPC.
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: () => {},
  readAgentAttentionNotificationSound: () => undefined
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function complete(sessionId: string, completedAt: number): void {
  for (const listener of listeners) {
    listener({
      type: 'completion',
      completion: {
        scope: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'repo::/a',
          workspaceKind: 'git-worktree'
        },
        sessionId,
        turnId: `turn-${completedAt}`,
        outcome: 'success',
        completedAt
      }
    })
  }
}

function mountWorker(executionHostId: ExecutionHostId): () => number | undefined {
  const worker = makeStructuredChatTab({
    id: structuredAgentSessionTabId('worker-session'),
    entityId: 'worker-session',
    worktreeId: 'repo::/a',
    executionHostId
  })
  const contexts = {
    [chatPaneKey(worker.entityId)]: {
      taskId: 'task',
      dispatchId: 'dispatch',
      parentPaneKey: 'coordinator-pane'
    }
  }
  useAppStore.setState({
    activeWorktreeId: 'repo::/b',
    worktreeActivityStamps: NO_ACTIVITY_STAMPS,
    worktreesByRepo: {
      repo: [
        makeWorktree({ id: 'repo::/a', repoId: 'repo', lastActivityAt: 1 }),
        makeWorktree({ id: 'repo::/b', repoId: 'repo', lastActivityAt: 2 })
      ]
    },
    unifiedTabsByWorktree: {
      'repo::/a': [worker]
    },
    runtimeAgentOrchestrationByPaneKey: {},
    remoteAgentOrchestrationByHost: {}
  })
  // Through the store action, so a host's worker context lands in that host's map as it does live.
  useAppStore.getState().setRuntimeAgentOrchestrationByPaneKey(contexts, executionHostId)
  render(<StructuredAgentSessionAttentionBridge />)
  return () => {
    const state = useAppStore.getState()
    const row = state.worktreesByRepo.repo?.find((w) => w.id === 'repo::/a')
    return row && selectWorkspaceLastActivityAt(state.worktreeActivityStamps, row)
  }
}

it("stamps a dispatched chat worker's workspace when it finishes, once per window", () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const readStamp = mountWorker('local')
  const sortEpoch = useAppStore.getState().sortEpoch

  act(() => complete('other-session', 1))
  expect(readStamp()).toBe(1)

  act(() => complete('worker-session', 1))
  expect(readStamp()).toBe(1_000_000)
  expect(useAppStore.getState().sortEpoch).toBe(sortEpoch + 1)

  vi.setSystemTime(1_005_000)
  act(() => complete('worker-session', 2))
  expect(readStamp()).toBe(1_000_000)
  expect(useAppStore.getState().sortEpoch).toBe(sortEpoch + 1)
})

it('leaves an environment-owned worker to its owning host', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const readStamp = mountWorker(toRuntimeExecutionHostId('env-1'))

  act(() => complete('worker-session', 1))
  expect(readStamp()).toBe(1)
})

function mountLocalChat(options: {
  viewed?: boolean
  isUnread?: boolean
}): () => number | undefined {
  const chat = makeStructuredChatTab({
    id: structuredAgentSessionTabId('chat-session'),
    entityId: 'chat-session',
    worktreeId: 'repo::/a',
    executionHostId: 'local'
  })
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: options.viewed ? 'repo::/a' : 'repo::/b',
    activeTabId: options.viewed ? chat.id : null,
    groupsByWorktree: options.viewed
      ? {
          'repo::/a': [
            {
              id: 'group-a',
              worktreeId: 'repo::/a',
              activeTabId: chat.id,
              tabOrder: [chat.id]
            }
          ]
        }
      : {},
    worktreeActivityStamps: NO_ACTIVITY_STAMPS,
    worktreesByRepo: {
      repo: [
        makeWorktree({
          id: 'repo::/a',
          repoId: 'repo',
          lastActivityAt: 1,
          isUnread: options.isUnread ?? false
        }),
        makeWorktree({ id: 'repo::/b', repoId: 'repo', lastActivityAt: 2 })
      ]
    },
    unifiedTabsByWorktree: {
      'repo::/a': [chat]
    },
    runtimeAgentOrchestrationByPaneKey: {},
    remoteAgentOrchestrationByHost: {}
  })
  render(<StructuredAgentSessionAttentionBridge />)
  return () => {
    const state = useAppStore.getState()
    const row = state.worktreesByRepo.repo?.find((w) => w.id === 'repo::/a')
    return row && selectWorkspaceLastActivityAt(state.worktreeActivityStamps, row)
  }
}

it('stamps a viewed native chat workspace when a turn finishes', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  notePresence()
  const readStamp = mountLocalChat({ viewed: true })
  act(() => useAppStore.getState().bumpWorktreeActivity('repo::/a'))
  vi.setSystemTime(1_000_500)
  const sortEpoch = useAppStore.getState().sortEpoch

  act(() => complete('chat-session', 1))
  expect(readStamp()).toBe(1_000_500)
  expect(useAppStore.getState().sortEpoch).toBe(sortEpoch + 1)
  expect(
    useAppStore.getState().worktreesByRepo.repo?.find((w) => w.id === 'repo::/a')?.isUnread
  ).toBe(false)
})

it('advances lastActivityAt when an already-unread native chat workspace finishes another turn', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const readStamp = mountLocalChat({ isUnread: true })

  act(() => complete('chat-session', 1))
  expect(readStamp()).toBe(1_000_000)
})
