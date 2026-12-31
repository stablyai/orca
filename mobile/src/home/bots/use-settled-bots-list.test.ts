import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botsListScope, useSettledBotsList } from './use-settled-bots-list'

type Input = Parameters<typeof useSettledBotsList<string>>[0]

let drawn: string | null = null
let renderer: ReactTestRenderer | null = null

function Harness(props: Input) {
  drawn = useSettledBotsList(props)
  return null
}

const DESK = { id: 'desk', generation: 0 }
const LAPTOP = { id: 'laptop', generation: 0 }

const OWN_AND_SHARED: Input = {
  current: 'own, shared',
  scope: botsListScope('me', [DESK, LAPTOP], ['shared:desk:ivy', 'shared:laptop:juno']),
  settled: true,
  loading: false,
  watching: true
}

async function show(input: Input): Promise<void> {
  await act(async () => {
    if (renderer) {
      renderer.update(createElement(Harness, input))
    } else {
      renderer = create(createElement(Harness, input))
    }
  })
}

beforeEach(() => vi.useFakeTimers())

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = null
  vi.useRealTimers()
})

it('never shows a share again once it is removed while another computer reconnects', async () => {
  await show(OWN_AND_SHARED)
  const reconnecting = { ...OWN_AND_SHARED, current: 'names only', settled: false }
  await show(reconnecting)
  expect(drawn).toBe('own, shared')

  // The same computers and shares, re-sorted by which connected last.
  const resorted = botsListScope('me', [LAPTOP, DESK], ['shared:laptop:juno', 'shared:desk:ivy'])
  await show({ ...reconnecting, scope: resorted })
  expect(drawn).toBe('own, shared')

  const removed = {
    ...reconnecting,
    current: 'own names only',
    scope: botsListScope('me', [LAPTOP, DESK], ['shared:laptop:juno'])
  }
  await show(removed)
  expect(drawn).toBe('own names only')
  await show({ ...removed, watching: false })
  await show(removed)
  expect(drawn).toBe('own names only')
})

it('stops standing in 3 s after a wait began, however often the connection changes', async () => {
  await show(OWN_AND_SHARED)
  for (const current of ['drop', 'redial', 'drop again']) {
    await show({ ...OWN_AND_SHARED, current, settled: false })
    expect(drawn).toBe('own, shared')
    await act(async () => {
      vi.advanceTimersByTime(900)
    })
  }
  await act(async () => {
    vi.advanceTimersByTime(300)
  })
  expect(drawn).toBe('drop again')
})
