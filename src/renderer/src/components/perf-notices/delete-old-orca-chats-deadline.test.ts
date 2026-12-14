import { afterEach, expect, it, vi } from 'vitest'
import { requestOldOrcaChatDeletion } from './DeleteOldOrcaChatsDialog'
import type { OldOrcaChatsDeletion } from '../../../../shared/workspace-cleanup/old-orca-chats'

const settings = vi.hoisted(() => ({ deleteOrcaChatsWithWorkspace: true }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ settings }) } }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  settings.deleteOrcaChatsWithWorkspace = true
})

it('keeps the outcome uncertain when the setting write outlasts the renderer deadline', async () => {
  vi.useFakeTimers()
  settings.deleteOrcaChatsWithWorkspace = false
  const reply = Promise.withResolvers<{ ok: true; result: OldOrcaChatsDeletion }>()
  vi.stubGlobal('window', { api: { runtime: { call: () => reply.promise } } })
  const result = requestOldOrcaChatDeletion('preview')
  await vi.advanceTimersByTimeAsync(600_000)
  settings.deleteOrcaChatsWithWorkspace = true
  reply.resolve({ ok: true, result: { status: 'done', deleted: 1, bytes: 1024, left: 0 } })
  expect(await result).toEqual({ status: 'reply-unknown' })
})

it('reports uncertainty when the host reply is missing even with the setting on', async () => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<{ ok: true; result: OldOrcaChatsDeletion }>()
  vi.stubGlobal('window', { api: { runtime: { call: () => reply.promise } } })
  const result = requestOldOrcaChatDeletion('preview')
  await vi.advanceTimersByTimeAsync(600_000)
  expect(await result).toEqual({ status: 'reply-unknown' })
  reply.resolve({ ok: true, result: { status: 'done', deleted: 1, bytes: 1024, left: 0 } })
})
