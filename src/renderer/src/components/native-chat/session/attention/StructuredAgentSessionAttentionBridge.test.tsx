// @vitest-environment happy-dom
// A chat worker's finish raises no unread and has no PTY, so it must stamp Recent itself (#50660).
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  NO_ACTIVITY_STAMPS,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { makeStructuredChatTab, makeTabGroup } from '@/store/slices/tabs/tab-group.test-fixture'
import { startOnScreenAttentionScan } from '@/attention/on-screen-attention-scan'
import { subscribeStructuredAttentionViews } from '@/attention/agent-subject-read-actions'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/view/agent-session-attention-capabilities'
import type { AgentSessionSubscribeEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import * as transport from '../structured/read/structured-agent-session-read-transport'
import { useStructuredAgentSessionRead } from '../structured/read/use-structured-agent-session-read'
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

it('retries only unaccepted Codex receipts while the same reply stays on screen', async () => {
  const sessionId = 'worker-session'
  const worktreeId = 'repo::/a'
  const tabId = structuredAgentSessionTabId(sessionId)
  const target = { kind: 'local' } as const
  let receive: (frame: AgentSessionSubscribeEvent) => void
  vi.spyOn(transport, 'startStructuredAgentSessionReadTransport').mockImplementation((args) => {
    receive = args.applyEvent
    return { captureHistoryReadGuard: () => () => true, dispose: () => {} }
  })
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
  setLocalRuntimeCapabilitiesForTests([AGENT_SESSION_ATTENTION_ACK_RUNTIME_CAPABILITY])

  const calls: string[] = []
  let unread: string | null = 'a'
  const pending = Promise.withResolvers<void>()
  vi.stubGlobal('api', {
    runtime: {
      call: async ({ params }: { params: { observedCodexTurnId?: string } }) => {
        const turn = params.observedCodexTurnId
        if (turn) {
          calls.push(turn)
          if (calls.length === 1) {
            return { ok: true, result: { acknowledged: true, providerTurn: 'retry' } }
          }
          if (calls.length === 2) {
            await pending.promise
            throw new Error('read timed out')
          }
          unread = null
          if (turn === 'b') {
            return { ok: true, result: { acknowledged: true } }
          }
        }
        return { ok: true, result: { acknowledged: true, providerTurn: 'accepted' } }
      }
    }
  })

  mountWorker('local')
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: worktreeId,
    groupsByWorktree: {
      [worktreeId]: [makeTabGroup({ id: 'g', worktreeId, activeTabId: tabId, tabOrder: [tabId] })]
    }
  })
  const stop = startOnScreenAttentionScan(useAppStore, {
    readDesktopAway: null,
    subscribeStructuredViews: subscribeStructuredAttentionViews,
    subscribePresenceSignals: () => () => {}
  })
  renderHook(() => useStructuredAgentSessionRead({ sessionId, target, tracksCodexRead: true }))
  const publish = async (sequence: number, latest: string, reply: string, withTurn = false) => {
    const cursor = { epoch: 'e', sequence }
    const items: AgentJournalRenderItem[] = [
      {
        itemId: `reply-${reply}`,
        revision: 1,
        observedAt: 2,
        sequence: 2,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done' }] },
        turnScope: { kind: 'turn', turnItemId: `turn-${reply}` }
      }
    ]
    if (withTurn) {
      items.unshift({
        itemId: `turn-${reply}`,
        observedAt: 1,
        revision: 2,
        sequence: 1,
        body: { kind: 'turn', turnId: reply, state: 'completed' }
      })
    }
    await act(async () =>
      receive({
        type: 'snapshot',
        sessionId,
        fence: 1,
        page: {
          sessionId,
          epoch: 'e',
          direction: 'tail',
          items,
          submissions: [],
          removedItemIds: [],
          window: { oldest: cursor, newest: cursor, nextCursor: cursor },
          hasOlder: true,
          hasNewer: false,
          latestTurn: {
            itemId: `turn-${latest}`,
            observedAt: 1,
            turn: { turnId: latest, state: 'completed' }
          }
        }
      })
    )
  }
  try {
    await publish(2, 'a', 'a')
    await publish(3, 'a', 'a')
    expect(calls).toEqual(['a', 'a'])
    await publish(4, 'a', 'a', true)
    expect(calls).toEqual(['a', 'a'])
    await act(async () => pending.resolve())
    await publish(5, 'a', 'a')
    expect(calls).toEqual(['a', 'a'])
    expect(unread).toBe('a')
    clock.mockReturnValue(110_000)
    await publish(6, 'a', 'a')
    expect(unread).toBeNull()
    unread = 'b'
    await publish(7, 'a', 'a', true)
    await publish(8, 'b', 'a')
    expect(calls).toEqual(['a', 'a', 'a'])
    expect(unread).toBe('b')
    await publish(9, 'b', 'b')
    await publish(10, 'b', 'b', true)
    expect(calls).toEqual(['a', 'a', 'a', 'b'])
    expect(unread).toBeNull()
  } finally {
    stop()
    setLocalRuntimeCapabilitiesForTests(null)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  }
})
