// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionHistoryResult } from '#shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHistoryWindow } from './use-structured-agent-session-history-window'

const readHistory = vi.hoisted(() => vi.fn<() => Promise<AgentSessionHistoryResult>>())
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: readHistory
}))
afterEach(cleanup)

function page(sequence: number): AgentSessionHistoryResult {
  const cursor = { epoch: 'e1', sequence }
  return {
    ok: true,
    page: {
      sessionId: 's1',
      epoch: 'e1',
      direction: 'before',
      items: [
        {
          itemId: `m${sequence}`,
          revision: 1,
          sequence,
          observedAt: 1,
          turnScope: { kind: 'thread' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'text' }] }
        }
      ],
      removedItemIds: [],
      submissions: [],
      window: { oldest: cursor, newest: cursor, nextCursor: cursor },
      hasOlder: true,
      hasNewer: false
    }
  }
}

const hit = (sequence: number) => ({ itemId: `m${sequence}`, sequence, occurrence: 0, index: 0 })

it('restores the saved slice untouched by reads that were in flight when a question left it', async () => {
  readHistory.mockResolvedValueOnce(page(9))
  const { result } = renderHook(() =>
    useStructuredAgentSessionHistoryWindow({ kind: 'local' }, 's1', 'e1')
  )
  await act(async () => void (await result.current.open(hit(9))))
  const older = Promise.withResolvers<AgentSessionHistoryResult>()
  const jump = Promise.withResolvers<AgentSessionHistoryResult>()
  readHistory.mockReturnValueOnce(older.promise).mockReturnValueOnce(jump.promise)
  let saved: ReturnType<typeof result.current.beginQuestionLive> = null
  const reads: Promise<unknown>[] = []
  act(() => void reads.push(result.current.loadOlder(), result.current.open(hit(2))))
  act(() => {
    saved = result.current.beginQuestionLive()
  })
  expect(result.current.state).toBeNull()
  await act(async () => {
    older.resolve(page(8))
    jump.resolve(page(2))
    await Promise.all(reads)
  })
  expect(result.current.state).toBeNull()
  act(() => void saved?.restore())
  expect(result.current.state?.items.map((item) => item.itemId)).toEqual(['m9'])
})

it.each([
  [{ kind: 'environment', environmentId: 'other' }, 's1', 'e1'],
  [{ kind: 'local' }, 's2', 'e1'],
  [{ kind: 'local' }, 's1', 'e2']
] satisfies [RuntimeClientTarget, string, string][])(
  'does not restore a question checkpoint after the host, session or epoch changes',
  async (target, sessionId, epoch) => {
    readHistory.mockResolvedValueOnce(page(9))
    const { result, rerender } = renderHook(
      (props: { target: RuntimeClientTarget; sessionId: string; epoch: string }) =>
        useStructuredAgentSessionHistoryWindow(props.target, props.sessionId, props.epoch),
      { initialProps: { target: { kind: 'local' }, sessionId: 's1', epoch: 'e1' } }
    )
    await act(async () => void (await result.current.open(hit(9))))
    const saved: { current: ReturnType<typeof result.current.beginQuestionLive> } = {
      current: null
    }
    act(() => {
      saved.current = result.current.beginQuestionLive()
    })
    rerender({ target, sessionId, epoch })
    expect(saved.current?.restore()).toBeNull()
    expect(result.current.state).toBeNull()
  }
)
