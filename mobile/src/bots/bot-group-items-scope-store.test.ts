import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { createInMemoryAsyncStorage } from '../test-support/in-memory-async-storage'

const KEY = 'orca:botGroupItemsEverywhere'
let storage = createInMemoryAsyncStorage()
vi.mock('@react-native-async-storage/async-storage', () => ({
  get default() {
    return storage
  }
}))

/** A fresh app launch over the same phone storage. */
async function launch() {
  vi.resetModules()
  const { useBotGroupItemsScope } = await import('./bot-group-items-scope-store')
  return async (hostKey: string, groupId: string) => {
    let current: ReturnType<typeof useBotGroupItemsScope> | undefined
    const Reader = () => {
      current = useBotGroupItemsScope(hostKey, groupId)
      return null
    }
    await act(async () => void create(createElement(Reader)))
    return {
      scope: () => current?.scope,
      pick: (scope: 'group' | 'all') => act(async () => current?.setScope(scope))
    }
  }
}

beforeEach(() => {
  storage = createInMemoryAsyncStorage()
})

it('keeps Everywhere across launches for the group and host it was picked on only', async () => {
  const before = await (await launch())('desk\nlocal', 'crew')
  expect(before.scope()).toBe('group')
  await before.pick('all')
  expect(before.scope()).toBe('all')

  const open = await launch()
  const crew = await open('desk\nlocal', 'crew')
  expect(crew.scope()).toBe('all')
  expect((await open('desk\nlocal', 'harbor')).scope()).toBe('group')
  expect((await open('desk\nruntime:server', 'crew')).scope()).toBe('group')

  await crew.pick('group')
  expect((await (await launch())('desk\nlocal', 'crew')).scope()).toBe('group')
})

it('keeps a group another page saved after this one loaded', async () => {
  const crew = await (await launch())('desk\nlocal', 'crew')
  await storage.setItem(KEY, JSON.stringify(['desk\nlocal\u0000harbor']))
  await crew.pick('all')
  expect(await storage.getItem(KEY)).toBe(
    JSON.stringify(['desk\nlocal\u0000harbor', 'desk\nlocal\u0000crew'])
  )
})
