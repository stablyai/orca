// @vitest-environment happy-dom
// A read outside React (peek) knows a bot's value only while it is current; anything else is unknown.
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'
import { createBotHostPerBotRead } from './bot-host-per-bot-read'

// The host answers each read from here; a read waits until the test settles it.
const host = vi.hoisted(() => ({
  pending: [] as { resolve: (answer: unknown) => void; reject: (error: Error) => void }[]
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise((resolve, reject) => host.pending.push({ resolve, reject }))
}))

const bot = { hostId: 'local', id: 'bot' } as const
const other = { hostId: 'local', id: 'other' } as const

async function answer(values: Record<string, string>): Promise<void> {
  await act(async () => host.pending.shift()?.resolve({ values }))
}
async function fail(): Promise<void> {
  // As a host refuses while it can't tell.
  await act(async () => host.pending.shift()?.reject(new Error('runtime_unavailable')))
}

it('peeks a value only while it is current: answered, listened to, not failed, no change being read', async () => {
  const read = createBotHostPerBotRead<string, { values: Record<string, string> }>({
    method: 'test.values',
    kinds: ['chats'],
    pick: (reply) => reply.values,
    same: (a, b) => a === b
  })
  // Nothing listens yet, so nothing is known.
  expect(read.peek(bot)).toBeUndefined()

  const row = renderHook(() => read.useValue(bot))
  // Asked, not answered.
  expect(read.peek(bot)).toBeUndefined()
  await answer({ bot: 'one' })
  expect(read.peek(bot)).toEqual({ value: 'one' })
  // A host lists only bots that have a value: another bot's is known to be none.
  expect(read.peek(other)).toEqual({ value: undefined })

  // A change is being read again: what was read may be stale.
  act(() => emitBotsChangedWindowEvent('local'))
  expect(read.peek(bot)).toBeUndefined()
  await answer({ bot: 'two' })
  expect(read.peek(bot)).toEqual({ value: 'two' })

  // A second change arrives while the first is being read: the first answer may predate it, so
  // only the read after it makes the value known again.
  act(() => emitBotsChangedWindowEvent('local'))
  act(() => emitBotsChangedWindowEvent('local'))
  await answer({ bot: 'stale' })
  expect(read.peek(bot)).toBeUndefined()
  await answer({ bot: 'two' })
  expect(read.peek(bot)).toEqual({ value: 'two' })

  // The host is unavailable: the row keeps its last value, but it is not known.
  act(() => emitBotsChangedWindowEvent('local'))
  await fail()
  expect(row.result.current).toBe('two')
  expect(read.peek(bot)).toBeUndefined()
  expect(read.peek(other)).toBeUndefined()
  act(() => emitBotsChangedWindowEvent('local'))
  await answer({ bot: 'three' })
  expect(read.peek(bot)).toEqual({ value: 'three' })

  // Nothing listens: the host's changes go unheard, so the last value is not known.
  row.unmount()
  expect(read.peek(bot)).toBeUndefined()

  // Listening again: the last value stays unknown until a fresh read answers, and a failed one
  // leaves it unknown.
  const again = renderHook(() => read.useValue(bot))
  expect(read.peek(bot)).toBeUndefined()
  await fail()
  expect(read.peek(bot)).toBeUndefined()
  act(() => emitBotsChangedWindowEvent('local'))
  await answer({ bot: 'four' })
  expect(read.peek(bot)).toEqual({ value: 'four' })
  again.unmount()
})
