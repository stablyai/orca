import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useCalmConnectionState } from './calm-connection-state'
import type { ConnectionState } from './connection-state'
import { recordSocketDeadlineAppState } from './socket-deadline-clock'
import { followPageVisibility } from '../../mobile-web-shell/bridge/page-lifecycle/page-foreground-clock'

const HOUR = 60 * 60_000

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers({ now: 10 * HOUR })
})
afterEach(() => {
  recordSocketDeadlineAppState('active')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Shown = { state: ConnectionState; hostId?: string; since?: number }

function screen(first: Shown) {
  const seen: ConnectionState[] = []
  function Probe({ state, hostId = 'a', since = 5 * HOUR }: Shown) {
    seen.push(useCalmConnectionState(state, since, hostId))
    return null
  }
  let root: ReturnType<typeof create> | undefined
  act(() => void (root = create(createElement(Probe, first))))
  return {
    seen,
    now: () => seen.at(-1),
    show: (next: Shown) => act(() => root!.update(createElement(Probe, next)))
  }
}
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

it('counts the quiet seconds of each computer alone', () => {
  const page = screen({ state: 'connected' })
  page.show({ state: 'reconnecting' })
  wait(6_000)
  expect(page.now()).toBe('reconnecting')

  // Another one that just dropped, though its connection is hours old: no frame shows the first one's.
  page.seen.length = 0
  page.show({ state: 'reconnecting', hostId: 'b', since: 6 * HOUR })
  wait(4_900)
  expect(new Set(page.seen)).toEqual(new Set(['connected']))
  wait(200)
  expect(page.now()).toBe('reconnecting')

  page.show({ state: 'connected', hostId: 'c' })
  expect(page.now()).toBe('connected')
})

it('counts no time while the page can’t be seen', () => {
  const page = Object.assign(new EventTarget(), { hidden: false })
  const see = (visible: boolean) => {
    page.hidden = !visible
    act(() => void page.dispatchEvent(new Event('visibilitychange')))
  }
  const stop = followPageVisibility(page)
  const chat = screen({ state: 'connected' })
  chat.show({ state: 'reconnecting' })
  wait(1_000)
  see(false)
  wait(60_000)
  see(true)
  wait(4_900)
  expect(new Set(chat.seen)).toEqual(new Set(['connected']))
  wait(200)
  expect(chat.now()).toBe('reconnecting')
  stop()
})
