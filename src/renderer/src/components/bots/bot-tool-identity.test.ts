// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotTools } from './bot-tool-checks'
import { changed } from './bot-tools-revision'

const list = (name: string) => ({ own: [{ name, detail: 'https://example.org', remote: true }] })
const pending = () => Promise.withResolvers<ReturnType<typeof list>>()
let reply = pending()
let checked = Promise.withResolvers<{ problems: Record<string, unknown> }>()
let agent = 'codex'
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callBotRpc: (_bot: unknown, method: string) =>
    method === 'bots.tools.problems' ? checked.promise : reply.promise
}))
vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => [{ hostId: 'local', id: 'a', agent }],
  readHostBots: () => []
}))

afterEach(cleanup)

const useView = (bot: BotRef) => useBotTools(bot, 'finished').view
const local: BotRef = { hostId: 'local', id: 'a' }
const remote: BotRef = { hostId: 'ssh:other', id: 'a' }
const ready = (name: string) => ({ status: 'ready', tools: list(name), problems: {} })

it('isolates tool replies across hosts, agents and revisions even when a reader returns', async () => {
  reply = pending()
  const reader = renderHook(useView, { initialProps: local })
  await act(async () => reply.resolve(list('local')))
  expect(reader.result.current).toEqual(ready('local'))
  reply = pending()
  const delayed = reply
  reader.rerender(remote)
  expect(reader.result.current).toEqual({ status: 'loading' })
  reader.rerender(local)
  expect(reader.result.current).toEqual(ready('local'))
  await act(async () => delayed.reject(new Error('offline')))
  expect(reader.result.current).toEqual(ready('local'))
  reply = pending()
  agent = 'claude'
  reader.rerender(local)
  expect(reader.result.current).toEqual({ status: 'loading' })
  await act(async () => reply.resolve(list('claude')))
  expect(reader.result.current).toEqual(ready('claude'))
  reply = pending()
  act(() => changed())
  expect(reader.result.current).toEqual({ status: 'loading' })
  await act(async () => reply.reject(new Error('failed')))
  expect(reader.result.current).toEqual({ status: 'error', message: 'failed' })
})

it('keeps an active reader on its tools, checking again, while this window reads them again', async () => {
  reply = pending()
  const reader = renderHook((bot: BotRef) => useBotTools(bot, 'check'), {
    initialProps: { hostId: 'local', id: 'c' }
  })
  await act(async () => reply.resolve(list('shown')))
  await act(async () => checked.resolve({ problems: { shown: { kind: 'failed', detail: 'x' } } }))
  const { tools } = reader.result.current.view as { tools: unknown }
  reply = pending()
  checked = Promise.withResolvers()
  act(() => changed())
  expect(reader.result.current).toEqual({
    view: { status: 'ready', tools, problems: { shown: { kind: 'unconfirmed' } } },
    refreshing: true
  })
  await act(async () => reply.resolve(list('next')))
  expect(reader.result.current.view).toMatchObject({ status: 'ready', tools: list('next') })
  expect(reader.result.current.refreshing).toBe(false)
  reader.rerender({ hostId: 'ssh:other', id: 'c' })
  expect(reader.result.current.view).toEqual({ status: 'loading' })
})

it('keeps only the latest list through refresh, inactive changes and remount', async () => {
  reply = pending()
  const first = reply
  const reader = renderHook(useView, { initialProps: { ...remote, id: 'b' } })
  reply = pending()
  const older = reply
  act(() => emitBotsChangedWindowEvent(remote.hostId))
  reply = pending()
  act(() => emitBotsChangedWindowEvent(remote.hostId))
  await act(async () => reply.resolve(list('new')))
  expect(reader.result.current).toEqual(ready('new'))
  await act(async () => {
    older.resolve(list('old'))
    first.resolve(list('initial'))
  })
  expect(reader.result.current).toEqual(ready('new'))
  reply = pending()
  act(() => emitBotsChangedWindowEvent(remote.hostId))
  await act(async () => reply.resolve(list('refreshed')))
  expect(reader.result.current).toEqual(ready('refreshed'))
  reader.unmount()
  const warm = renderHook(useView, { initialProps: { ...remote, id: 'b' } })
  expect(warm.result.current).toEqual(ready('refreshed'))
  warm.unmount()
  emitBotsChangedWindowEvent(remote.hostId)
  reply = pending()
  const next = renderHook(useView, { initialProps: { ...remote, id: 'b' } })
  expect(next.result.current).toEqual({ status: 'loading' })
  await act(async () => reply.resolve(list('remount')))
  expect(next.result.current).toEqual(ready('remount'))
})
