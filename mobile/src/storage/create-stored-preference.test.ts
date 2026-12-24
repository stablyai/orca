import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { createStoredPreference } from './create-stored-preference'

const stored = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => stored.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      stored.set(key, value)
    })
  }
}))

it('keeps a choice made while the saved value is still loading', async () => {
  stored.set('orca:testChoice', 'true')
  let finishRead = (_raw: string | null): void => {}
  const slowRead = () =>
    new Promise<string | null>((resolve) => {
      finishRead = resolve
    })
  vi.mocked(AsyncStorage.getItem).mockImplementationOnce(slowRead)
  const { useValue, setValue } = createStoredPreference<boolean>({
    key: 'orca:testChoice',
    initial: true,
    decode: (raw) => raw === 'true',
    encode: String,
    saveFailedMessage: 'not saved'
  })
  await vi.waitFor(() => expect(AsyncStorage.getItem).toHaveBeenCalledOnce())

  setValue(false)
  finishRead('true')
  // The late read settles before a reader mounts, so its re-read cannot mask a lost choice.
  await vi.waitFor(() => expect(stored.get('orca:testChoice')).toBe('false'))

  const seen: boolean[] = []
  function Reader() {
    seen.push(useValue())
    return null
  }
  let renderer: ReactTestRenderer | undefined
  await act(async () => {
    renderer = create(createElement(Reader))
  })
  expect(seen).toEqual([false])
  act(() => renderer?.unmount())
})
