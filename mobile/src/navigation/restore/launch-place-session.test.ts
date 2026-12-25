import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import {
  decideLaunchPlace,
  LAUNCH_PLACE_KEY,
  settleLaunchPlace,
  trackLaunchPlaceState,
  useRecordedPageSession
} from './launch-place-session'

const disk = vi.hoisted(() => ({ values: new Map<string, string>(), writes: 0, full: false }))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    setItem: async (key: string, value: string) => {
      disk.writes += 1
      if (disk.full) {
        throw new Error('disk full')
      }
      disk.values.set(key, value)
    }
  }
}))
vi.mock('react-native', () => ({ AppState: { currentState: 'active' } }))
vi.mock('expo-router', () => ({ useRoute: () => ({ key: 'screen' }) }))

const MINUTE = 60 * 1000
const START = 1_800_000_000_000
const HOST = '/h/mac'
const SESSION = '/h/mac/session/w1'

it('stores every new place a page reports, and skips reports that change nothing a launch reads', async () => {
  vi.useFakeTimers({ now: START })
  const stored = () => JSON.parse(disk.values.get(LAUNCH_PLACE_KEY) ?? 'null')
  let record!: (href: string) => void
  function Page() {
    record = useRecordedPageSession()
    return null
  }
  const report = (href: string) =>
    act(async () => {
      record(href)
    })
  const params = { hostId: 'mac' }
  trackLaunchPlaceState(() => ({
    routes: [
      { name: 'index' },
      { name: 'h', state: { routes: [{ key: 'screen', name: '[hostId]/index', params }] } }
    ]
  }))
  act(() => {
    create(createElement(Page))
  })

  // Too early to store, so the same report later must still be.
  await report(SESSION)
  expect(stored()).toBeNull()
  decideLaunchPlace(null)
  await report(SESSION)
  expect(stored()).toEqual({ href: SESSION, tab: 'feed', leftAt: START, attempts: 0 })

  vi.setSystemTime(START + MINUTE)
  await report(SESSION)
  await report(SESSION)
  expect(disk.writes).toBe(1)

  disk.full = true
  await report(HOST)
  disk.full = false
  await report(HOST)
  expect(stored()).toMatchObject({ href: HOST, leftAt: START + MINUTE })

  // Leaving the app always stamps the time a launch counts from.
  vi.setSystemTime(START + 2 * MINUTE)
  settleLaunchPlace()
  expect(stored().leftAt).toBe(START + 2 * MINUTE)

  // An app that dies on screen never leaves, so the time can't go stale either.
  vi.setSystemTime(START + 60 * MINUTE)
  await report(HOST)
  expect(stored().leftAt).toBe(START + 60 * MINUTE)

  // A launch ignores a time in the future, so a clock set back is stored too.
  vi.setSystemTime(START + 59 * MINUTE)
  await report(HOST)
  expect(stored().leftAt).toBe(START + 59 * MINUTE)
  vi.useRealTimers()
})
