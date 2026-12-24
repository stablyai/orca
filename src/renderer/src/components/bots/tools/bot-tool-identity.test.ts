// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotTools, type BotToolsView } from './bot-tool-checks'
import { changed } from './bot-tools-revision'

const list = (name: string) => ({ own: [{ name, detail: 'https://example.org', remote: true }] })
const pending = () => Promise.withResolvers<ReturnType<typeof list>>()
let reply = pending()
let agent = 'codex'
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callBotRpc: () => reply.promise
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
  expect(reader.result.current).toEqual(ready('claude'))
  await act(async () => reply.reject(new Error('failed')))
  expect(reader.result.current).toEqual({ status: 'error', message: 'failed' })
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

const none = { status: 'ready', tools: { own: [] }, problems: {} }

it.each(['finished', 'none'] as const)(
  'keeps a list through its own reread only, never for another bot or host (%s)',
  async (check) => {
    const seen: BotToolsView[] = []
    const first: BotRef = { hostId: 'local', id: `kept-${check}` }
    reply = pending()
    const reader = renderHook(
      (bot: BotRef) => {
        const { view } = useBotTools(bot, check)
        seen.push(view)
        return view
      },
      { initialProps: first }
    )
    expect(seen).not.toContainEqual(none)
    expect(reader.result.current).toEqual({ status: 'loading' })
    await act(async () => reply.resolve(list('first')))
    const rereads = async (answer: () => void) => {
      reply = pending()
      seen.length = 0
      act(() => changed())
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.every((view) => view.status === 'ready')).toBe(true)
      await act(async () => answer())
    }
    await rereads(() => reply.resolve({ own: [] }))
    expect(reader.result.current).toEqual(none)
    await rereads(() => reply.resolve(list('first')))
    expect(reader.result.current).toEqual(ready('first'))

    for (const other of [
      { hostId: 'local', id: `other-${check}` },
      { hostId: 'ssh:other', id: first.id }
    ] satisfies BotRef[]) {
      reader.rerender(first)
      await act(async () => {})
      expect(reader.result.current).toEqual(ready('first'))
      reply = pending()
      seen.length = 0
      reader.rerender(other)
      expect(new Set(seen.map((view) => view.status))).toEqual(new Set(['loading']))
      await act(async () => reply.resolve(list('other')))
      expect(reader.result.current).toEqual(ready('other'))
    }

    reader.rerender(first)
    await act(async () => {})
    await rereads(() => reply.reject(new Error('failed')))
    expect(reader.result.current).toEqual({ status: 'error', message: 'failed' })
  }
)
