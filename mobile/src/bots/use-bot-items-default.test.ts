import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import { useBotItemsDefault, useBotItemsFilter } from './use-bot-items-default'

vi.mock('@react-native-async-storage/async-storage', () => {
  const stored = new Map<string, string>()
  return {
    default: {
      getItem: async (key: string) => stored.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        stored.set(key, value)
      }
    }
  }
})

it('resets temporary choices on reopen and keeps the saved opt-out across remounts', async () => {
  let drawer: ReactTestRenderer
  let filter: ReturnType<typeof useBotItemsFilter>
  let preference: ReturnType<typeof useBotItemsDefault>
  function Items({ room }: { room: string | null }) {
    preference = useBotItemsDefault()
    filter = useBotItemsFilter(room)
    return null
  }
  await act(async () => {
    drawer = create(createElement(Items, { room: 'a' }))
  })
  expect(filter![0]).toBe(true)
  act(() => filter[1](false))
  act(() => drawer.update(createElement(Items, { room: 'a' })))
  expect(filter![0]).toBe(false)
  act(() => drawer.update(createElement(Items, { room: null })))
  act(() => drawer.update(createElement(Items, { room: 'a' })))
  expect(filter![0]).toBe(true)
  await act(async () => preference.setNeedsYou(false))
  act(() => drawer.unmount())
  await act(async () => {
    drawer = create(createElement(Items, { room: 'a' }))
  })
  expect(filter![0]).toBe(false)
  act(() => filter[1](true))
  act(() => drawer.update(createElement(Items, { room: 'b' })))
  expect(filter![0]).toBe(false)
  act(() => drawer.unmount())
})
