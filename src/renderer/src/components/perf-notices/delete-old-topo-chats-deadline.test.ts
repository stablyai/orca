import { afterEach, expect, it, vi } from 'vitest'
import { requestOldTopoChatDeletion } from './DeleteOldTopoChatsDialog'
import type { OldTopoChatsDeletion } from '../../../../shared/workspace-cleanup/old-topo-chats'

const settings = vi.hoisted(() => ({ deleteTopoChatsWithWorkspace: true }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ settings }) } }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  settings.deleteTopoChatsWithWorkspace = true
})

it('keeps the outcome uncertain when the setting write outlasts the renderer deadline', async () => {
  vi.useFakeTimers()
  settings.deleteTopoChatsWithWorkspace = false
  const reply = Promise.withResolvers<{ ok: true; result: OldTopoChatsDeletion }>()
  vi.stubGlobal('window', { api: { runtime: { call: () => reply.promise } } })
  const result = requestOldTopoChatDeletion('preview')
  await vi.advanceTimersByTimeAsync(600_000)
  settings.deleteTopoChatsWithWorkspace = true
  reply.resolve({ ok: true, result: { status: 'done', deleted: 1, bytes: 1024, left: 0 } })
  expect(await result).toEqual({ status: 'reply-unknown' })
})

it('reports uncertainty when the host reply is missing even with the setting on', async () => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<{ ok: true; result: OldTopoChatsDeletion }>()
  vi.stubGlobal('window', { api: { runtime: { call: () => reply.promise } } })
  const result = requestOldTopoChatDeletion('preview')
  await vi.advanceTimersByTimeAsync(600_000)
  expect(await result).toEqual({ status: 'reply-unknown' })
  reply.resolve({ ok: true, result: { status: 'done', deleted: 1, bytes: 1024, left: 0 } })
})
