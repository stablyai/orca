// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'

type Page = { item: BotItem; events: []; earlierCursor: null }
const showBotItem = vi.hoisted(() => vi.fn<() => Promise<Page>>())
vi.mock('./use-bot-items', () => ({ showBotItem }))
const lookup = vi.hoisted(() => vi.fn<() => Promise<Page>>())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: lookup }))

afterEach(cleanup)

const bot = { id: 'agent', hostId: 'local' } as const

it('stays unrefreshed while a change that arrived during the first read is still being read', async () => {
  const reads: ((page: Page) => void)[] = []
  showBotItem.mockImplementation(() => new Promise((resolve) => reads.push(resolve)))
  const page = (title: string): Page => ({
    item: makeTestBotItem(1, { uid: 'queued-read', title }),
    events: [],
    earlierCursor: null
  })
  const { result } = renderHook(() => useBotItemView(bot, 'queued-read'))
  expect(reads).toHaveLength(1)
  // A new ask lands on the host while the first read is out.
  rereadBotItemView(bot, 'queued-read')
  await act(async () => reads[0]!(page('Before the ask')))
  expect(result.current.item?.title).toBe('Before the ask')
  expect(result.current.refreshed).toBe(false)
  expect(reads).toHaveLength(2)
  await act(async () => reads[1]!(page('After the ask')))
  expect(result.current.item?.title).toBe('After the ask')
  expect(result.current.refreshed).toBe(true)
})

const missing = new RuntimeRpcCallError({
  id: 'show',
  ok: false,
  error: { code: 'not_found', message: 'No such item' }
})

it('follows a reassignment on another member host before declaring an item deleted', async () => {
  const old = makeTestBot()
  const next = stampBotHost('runtime:away', old)
  const item = makeTestBotItem(42, { version: 2, owner: { botId: next.id, name: next.name } })
  const page: Page = { item, events: [], earlierCursor: null }
  showBotItem.mockRejectedValueOnce(missing).mockResolvedValueOnce(page)
  lookup.mockRejectedValueOnce(missing).mockResolvedValueOnce(page)
  let owner = old
  const { result, rerender } = renderHook(() =>
    useBotItemView(owner, item.uid, undefined, {
      members: [old, next],
      onOutsideGroup: () => assert.fail('Owner is a member'),
      onResolved: (found) => {
        owner = found.bot
      }
    })
  )
  await act(async () => {})
  expect(owner.hostId).toBe('runtime:away')
  expect(result.current.deleted).toBe(false)
  await act(async () => rerender())
  expect(result.current.item?.version).toBe(2)
  expect(result.current.deleted).toBe(false)
})

it('clears a previous deletion after a confirmed re-read', async () => {
  const item = makeTestBotItem(43)
  showBotItem
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ item, events: [], earlierCursor: null })
  const { result } = renderHook(() => useBotItemView(bot, item.uid))
  await act(async () => {})
  expect(result.current.deleted).toBe(true)
  await act(async () => rereadBotItemView(bot, item.uid))
  expect(result.current.deleted).toBe(false)
})

it('discards an outstanding owner miss when the new owner joins the group', async () => {
  const old = makeTestBot()
  const next = makeTestBot({ id: 'joining-owner' })
  const item = makeTestBotItem(44, { owner: { botId: next.id, name: next.name } })
  const page: Page = { item, events: [], earlierCursor: null }
  const stale = Promise.withResolvers<Page>()
  showBotItem.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
  lookup.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(page)
  let owner = old
  const { result, rerender } = renderHook(
    (members) =>
      useBotItemView(old, item.uid, undefined, {
        members,
        onOutsideGroup: () => assert.fail('Owner joined during lookup'),
        onResolved: (found) => {
          owner = found.bot
        }
      }),
    { initialProps: [old] }
  )
  await act(async () => {})
  rerender([old, next])
  await act(async () => stale.resolve(page))
  expect(result.current.deleted).toBe(false)
  expect(owner.id).toBe('joining-owner')
})

it('leaves a group walk without reporting deletion when the host found a nonmember', async () => {
  const old = makeTestBot()
  const item = makeTestBotItem(45, { owner: { botId: 'nonmember', name: null } })
  showBotItem.mockRejectedValueOnce(missing)
  lookup.mockResolvedValueOnce({ item, events: [], earlierCursor: null })
  let open = true
  const { result } = renderHook(() =>
    useBotItemView(old, item.uid, undefined, {
      members: [old],
      onResolved: () => assert.fail('Owner is outside the group'),
      onOutsideGroup: () => {
        open = false
      }
    })
  )
  await act(async () => {})
  expect(open).toBe(false)
  expect(result.current.deleted).toBe(false)
})
