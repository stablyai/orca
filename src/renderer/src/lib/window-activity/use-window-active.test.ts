// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type Relay = { report: (active: boolean) => void; answer: (active: boolean) => void }

// Each test gets a fresh module, so main's relay starts anew.
async function setup(): Promise<{
  relay: Relay
  useWindowActive: (enabled: boolean) => boolean
}> {
  let report: (active: boolean) => void = () => {}
  let answer: (active: boolean) => void = () => {}
  vi.stubGlobal('api', {
    ui: {
      onWindowActiveChanged: (callback: (active: boolean) => void) => {
        report = callback
        return () => {}
      },
      isWindowActive: () =>
        new Promise<boolean>((resolve) => {
          answer = resolve
        })
    }
  })
  const { useWindowActive } = await import('./use-window-active')
  return {
    relay: { report: (active) => report(active), answer: (active) => answer(active) },
    useWindowActive
  }
}

beforeEach(() => vi.resetModules())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Why: a chat shown again must not count the reader away while main is asked once more, or a row
// arriving in that wait reads as missed.
it('reads the last report at once when a view is shown again', async () => {
  const { relay, useWindowActive } = await setup()
  const view = renderHook(({ shown }) => useWindowActive(shown), {
    initialProps: { shown: true }
  })
  await act(async () => relay.answer(true))
  expect(view.result.current).toBe(true)
  view.rerender({ shown: false })
  expect(view.result.current).toBe(false)
  view.rerender({ shown: true })
  expect(view.result.current).toBe(true)
  act(() => relay.report(false))
  expect(view.result.current).toBe(false)
})

it('keeps a change main reports while its first answer is still on the way', async () => {
  const { relay, useWindowActive } = await setup()
  const view = renderHook(() => useWindowActive(true))
  expect(view.result.current).toBe(false)
  act(() => relay.report(true))
  await act(async () => relay.answer(false))
  expect(view.result.current).toBe(true)
})
