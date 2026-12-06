import { expect, it, vi } from 'vitest'
import { removeFeishuLocal } from './feishu-local-remove'

it('starts clearing receipt reactions before stopping and deleting the binding', async () => {
  const controller = new AbortController()
  const clearReactions = vi.fn(async () => {
    expect(controller.signal.aborted).toBe(false)
  })
  const stop = vi.fn(async () => controller.abort())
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

  expect(clearReactions.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0])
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

it('stops after the bounded cleanup timeout and keeps the binding when abort follows', async () => {
  vi.useFakeTimers()
  try {
    const controller = new AbortController()
    const clearReactions = vi.fn(() => {
      expect(controller.signal.aborted).toBe(false)
      return new Promise<void>((_, reject) => {
        controller.signal.addEventListener(
          'abort',
          () => reject(new Error('reaction cleanup aborted')),
          { once: true }
        )
      })
    })
    const stop = vi.fn(async () => controller.abort())
    const remove = vi.fn(async () => {})
    const connection = {
      binding: { account: 'account' },
      clearReactions,
      stop
    }
    const failedRemovals = new Set<string>()
    const active = new Map([['bot', connection]])

    const removal = removeFeishuLocal(
      {
        opening: Promise.resolve(),
        stopping: () => false,
        active,
        retiring: new Map(),
        failedRemovals,
        inbox: { remove },
        scope: 'scope',
        notify: () => {}
      },
      'bot'
    )
    const rejection = expect(removal).rejects.toThrow('Feishu reaction cleanup timed out')

    await vi.advanceTimersByTimeAsync(30_000)
    await rejection
    await Promise.resolve()
    expect(clearReactions.mock.invocationCallOrder[0]).toBeLessThan(
      stop.mock.invocationCallOrder[0]
    )
    expect(stop).toHaveBeenCalledOnce()
    expect(remove).not.toHaveBeenCalled()
    expect(failedRemovals.has('bot')).toBe(true)
    expect(active.get('bot')).toBe(connection)
  } finally {
    vi.useRealTimers()
  }
})
