// @vitest-environment happy-dom
import { renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import { useBotGroupRailOutline } from './use-bot-group-rail-outline'

// Pages of 40 posts, as the room's history reads return them.
const rpc = vi.hoisted(() => ({ calls: [] as number[] }))
vi.mock('@/lib/bot-group-rpc', () => ({
  callBotGroupRpc: async (
    _target: unknown,
    _method: string,
    params: { beforeSequence: number }
  ) => {
    rpc.calls.push(params.beforeSequence)
    const end = params.beforeSequence - 1
    const start = Math.max(1, end - 39)
    const messages: BotGroupMessage[] = []
    for (let sequence = start; sequence <= end; sequence += 1) {
      messages.push({
        id: `m${sequence}`,
        groupId: 'g',
        sequence,
        author: { kind: 'owner' },
        text: `post ${sequence}`,
        createdAt: sequence,
        turns: []
      })
    }
    return { messages, hasEarlier: start > 1 }
  }
}))

const group = { id: 'g', hostId: 'local' as const, members: [] }
const ids = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, index) => `m${from + index}`)

it('refills the outline when a same-room reset moves the loaded window forward', async () => {
  const { result, rerender } = renderHook(
    (props: { oldestSequence: number }) =>
      useBotGroupRailOutline({
        group,
        threadId: undefined,
        oldestSequence: props.oldestSequence,
        hasEarlier: true,
        isVisible: true
      }),
    { initialProps: { oldestSequence: 41 } }
  )
  await waitFor(() => expect(result.current).toHaveLength(40))
  expect(result.current?.map((entry) => entry.id)).toEqual(ids(1, 40))

  // Loaded window was 41-120 with outline 1-40; a reset returns the latest posts, 81-120.
  rerender({ oldestSequence: 81 })
  await waitFor(() => expect(result.current).toHaveLength(80))
  expect(result.current?.map((entry) => entry.id)).toEqual(ids(1, 80))
})

it('keeps what it read when earlier pages load into the transcript', async () => {
  const { result, rerender } = renderHook(
    (props: { oldestSequence: number }) =>
      useBotGroupRailOutline({
        group,
        threadId: undefined,
        oldestSequence: props.oldestSequence,
        hasEarlier: true,
        isVisible: true
      }),
    { initialProps: { oldestSequence: 81 } }
  )
  await waitFor(() => expect(result.current).toHaveLength(80))
  const calls = rpc.calls.length
  rerender({ oldestSequence: 41 })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(rpc.calls.length).toBe(calls)
  expect(result.current?.map((entry) => entry.id)).toEqual(ids(1, 80))
})

it('restores the finished cursor after refilling the gap a forward reset left', async () => {
  rpc.calls.length = 0
  const { result, rerender } = renderHook(
    (props: { oldestSequence: number }) =>
      useBotGroupRailOutline({
        group,
        threadId: undefined,
        oldestSequence: props.oldestSequence,
        hasEarlier: true,
        isVisible: true
      }),
    { initialProps: { oldestSequence: 4001 } }
  )
  await waitFor(() => expect(result.current).toHaveLength(4000), { timeout: 10000 })
  const calls = rpc.calls.length

  // A same-room reset moves the loaded window forward by one page, 4001-4040.
  rerender({ oldestSequence: 4041 })
  await waitFor(() => expect(result.current).toHaveLength(4040))
  expect(result.current?.map((entry) => entry.id)).toEqual(ids(1, 4040))
  await new Promise((resolve) => setTimeout(resolve, 100))
  // Only the gap page is read; the cached 1-4000 is not read again.
  expect(rpc.calls.slice(calls)).toEqual([4041])
})
