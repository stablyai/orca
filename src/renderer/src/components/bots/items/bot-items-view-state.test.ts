import { expect, it } from 'vitest'
import { boardColumnRowCount, groupCatalogReady, showBotItemsToolbar } from './bot-items-view-state'

it('counts each request and stopped run once in addition to the items', () => {
  expect(boardColumnRowCount(0, { needs: [], stoppedForSignIn: [1] })).toBe(1)
  expect(boardColumnRowCount(2, { needs: [1], stoppedForSignIn: [1, 2] })).toBe(5)
  expect(boardColumnRowCount(2, null)).toBe(2)
})

const empty = { mode: 'board', ready: true, rows: false, filtered: false } as const

it('keeps an empty board reversible only outside loading and search', () => {
  expect(showBotItemsToolbar(empty)).toBe(true)
  expect(showBotItemsToolbar({ ...empty, mode: 'list' })).toBe(false)
  expect(showBotItemsToolbar({ ...empty, searching: true })).toBe(false)
  expect(showBotItemsToolbar({ ...empty, ready: false })).toBe(false)
})

it('waits for configured members and their reads but not for an empty roster', () => {
  const local = { hostId: 'local', id: 'a' } as const
  const group = { hostId: local.hostId, members: [{ botId: local.id }] }
  const pending = () => false
  const cold = groupCatalogReady(group, [], pending)
  const matched = groupCatalogReady(group, [local], pending)
  const vacant = groupCatalogReady({ ...group, members: [] }, [], pending)
  expect([
    showBotItemsToolbar({ ...empty, catalogReady: cold }),
    showBotItemsToolbar({ ...empty, catalogReady: matched, ready: false }),
    showBotItemsToolbar({ ...empty, catalogReady: matched }),
    showBotItemsToolbar({ ...empty, catalogReady: vacant })
  ]).toEqual([false, false, true, true])
})

it('distinguishes a pending paired member from an offline one with the same bot id', () => {
  const local = { hostId: 'local', id: 'a' } as const
  const group = {
    hostId: local.hostId,
    members: [{ botId: local.id }],
    remoteMembers: [{ environmentId: 'peer', botId: local.id }]
  }
  expect(groupCatalogReady(group, [local], () => false)).toBe(false)
  expect(groupCatalogReady(group, [local], (host) => host === 'runtime:peer')).toBe(true)
})
