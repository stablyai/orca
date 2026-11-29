// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

import { noteOrchestrationSessionWorkersChanged } from './orchestration-session-workers'
import { useFocusedChatWorkers } from './focused-chat-workers'

const PRIOR = 'repo-1::/repos/repo-1/feature'
const POLL_MS = 3_000
let session = 0

function worker(): OrchestrationSessionWorker {
  return {
    dispatchId: 'd1',
    taskId: 't1',
    runId: 'r1',
    title: 'Worker',
    agent: 'claude',
    state: 'working',
    liveness: 'live',
    host: 'local',
    worktreeId: PRIOR
  } as OrchestrationSessionWorker
}

/** The prior workspace's focused group shows a chat whose session has a working worker. */
function seedFocusedChat(): string {
  session += 1
  const sessionId = `session-${session}`
  useAppStore.setState({
    groupsByWorktree: { [PRIOR]: [{ id: 'g1', activeTabId: 'tab-1' }] },
    activeGroupIdByWorktree: { [PRIOR]: 'g1' },
    unifiedTabsByWorktree: {
      [PRIOR]: [
        {
          id: 'tab-1',
          worktreeId: PRIOR,
          entityId: sessionId,
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          executionHostId: 'local',
          label: 'Chat'
        }
      ]
    }
  } as never)
  return sessionId
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  rpc.mockReset()
  rpc.mockResolvedValue({ workers: [worker()], workerNotices: true })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useFocusedChatWorkers owner scope', () => {
  it.each([
    ['visible (ordinary workspace)', true],
    ['hidden (bot page)', false]
  ])('a null owner drops a cached feed: no workers, listener, poll or notice read (%s)', async (_, visible) => {
    const sessionId = seedFocusedChat()
    type Props = { owner: string | null; shown: boolean }
    const { result, rerender } = renderHook(
      ({ owner, shown }: Props) => useFocusedChatWorkers(owner, shown),
      { initialProps: { owner: PRIOR, shown: true } as Props }
    )
    await flush()
    expect(result.current.workers).toHaveLength(1)
    // A bot page keeps the feed subscribed but hidden; an ordinary one keeps it visible.
    rerender({ owner: PRIOR, shown: visible })
    expect(result.current.workers).toHaveLength(1)

    // The sidebar loses its owner when the creation surface shows.
    rerender({ owner: null, shown: visible })
    expect(result.current.tab).toBeNull()
    expect(result.current.workers).toHaveLength(0)
    rpc.mockClear()

    noteOrchestrationSessionWorkersChanged(null, sessionId)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('never creates a feed for an uncached session while the owner is null', async () => {
    seedFocusedChat()
    const { result } = renderHook(() => useFocusedChatWorkers(null, true))
    await flush()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    })
    expect(result.current.workers).toHaveLength(0)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('reads and follows the chat again when the owner comes back', async () => {
    const sessionId = seedFocusedChat()
    const { result, rerender } = renderHook(
      ({ owner }: { owner: string | null }) => useFocusedChatWorkers(owner, true),
      { initialProps: { owner: null as string | null } }
    )
    await flush()
    expect(rpc).not.toHaveBeenCalled()

    rerender({ owner: PRIOR })
    await flush()
    expect(result.current.workers).toHaveLength(1)
    expect(rpc).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      { session: sessionId },
      expect.anything()
    )
  })

  it('lets a read already in flight settle without notifying or scheduling more', async () => {
    seedFocusedChat()
    let settle: (value: unknown) => void = () => {}
    rpc.mockImplementationOnce(() => new Promise((resolve) => (settle = resolve)))
    const { result, rerender } = renderHook(
      ({ owner }: { owner: string | null }) => useFocusedChatWorkers(owner, true),
      { initialProps: { owner: PRIOR as string | null } }
    )
    expect(rpc).toHaveBeenCalledTimes(1)
    rerender({ owner: null })
    await act(async () => {
      settle({ workers: [worker()], workerNotices: true })
      await Promise.resolve()
    })
    rpc.mockClear()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    })
    expect(result.current.workers).toHaveLength(0)
    expect(rpc).not.toHaveBeenCalled()
  })
})
