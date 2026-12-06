import { expect, it, vi } from 'vitest'
import { removeFeishuLocal } from './feishu-local-remove'

it('stops before clearing receipt reactions and deleting the binding', async () => {
  const clearReactions = vi.fn(async () => {})
  const stop = vi.fn(async () => {})
  const remove = vi.fn(async () => {})
  const connection = {
    binding: { account: 'account' },
    clearReactions,
    stop
  }
  const inbox = { remove }
  const failedRemovals = new Set<string>()

  await removeFeishuLocal(
    {
      opening: Promise.resolve(),
      stopping: () => false,
      active: new Map([['bot', connection]]),
      retiring: new Map(),
      failedRemovals,
      inbox,
      scope: 'scope',
      notify: () => {}
    },
    'bot'
  )

  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(clearReactions.mock.invocationCallOrder[0])
  expect(clearReactions.mock.invocationCallOrder[0]).toBeLessThan(
    remove.mock.invocationCallOrder[0]
  )
  expect(failedRemovals.size).toBe(0)
})

it('stops and keeps the binding when receipt reaction cleanup fails', async () => {
  const clearReactions = vi.fn(async () => {
    throw new Error('reaction cleanup failed')
  })
  const stop = vi.fn(async () => {})
  const remove = vi.fn(async () => {})
  const connection = {
    binding: { account: 'account' },
    clearReactions,
    stop
  }
  const inbox = { remove }
  const failedRemovals = new Set<string>()
  const active = new Map([['bot', connection]])

  await expect(
    removeFeishuLocal(
      {
        opening: Promise.resolve(),
        stopping: () => false,
        active,
        retiring: new Map(),
        failedRemovals,
        inbox,
        scope: 'scope',
        notify: () => {}
      },
      'bot'
    )
  ).rejects.toThrow('reaction cleanup failed')
  expect(stop).toHaveBeenCalledOnce()
  expect(remove).not.toHaveBeenCalled()
  expect(failedRemovals.has('bot')).toBe(true)
  expect(active.get('bot')).toBe(connection)
})
