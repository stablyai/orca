import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { usePageRecovery } from './use-page-recovery'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function mount() {
  const restarts: number[] = []
  const reasons: string[] = []
  let recovery!: ReturnType<typeof usePageRecovery>
  function Probe({ inView }: { inView: boolean }) {
    recovery = usePageRecovery({
      inView,
      restart: () => restarts.push(1),
      giveUp: (reason) => reasons.push(reason)
    })
    return null
  }
  let tree!: ReactTestRenderer
  act(() => {
    tree = create(createElement(Probe, { inView: true }))
  })
  return {
    restarts,
    reasons,
    get page() {
      return recovery
    },
    show: (inView: boolean) => act(() => tree.update(createElement(Probe, { inView })))
  }
}

it('gives up on a page that draws and then throws every time', () => {
  const screen = mount()
  act(() => screen.page.onPainted())
  act(() => screen.page.onFault('bad row'))
  act(() => screen.page.onPainted())
  act(() => screen.page.onFault('bad row'))
  expect(screen.restarts).toHaveLength(1)
  expect(screen.reasons).toEqual(['page-fault: bad row'])
})

it('gives up on a page whose process dies every time it has drawn', () => {
  const screen = mount()
  act(() => screen.page.onPainted())
  act(() => screen.page.onLoadFailed('render-process-gone', false))
  act(() => screen.page.onPainted())
  act(() => screen.page.onLoadFailed('render-process-gone', false))
  expect(screen.restarts).toHaveLength(1)
  expect(screen.reasons).toEqual(['render-process-gone'])
})

it('replaces a page that never draws after it was restarted', () => {
  const screen = mount()
  act(() => screen.page.onPainted())
  act(() => screen.page.onLoadFailed('render-process-gone', true))
  act(() => {
    vi.advanceTimersByTime(10_000)
  })
  expect(screen.reasons).toEqual(['stalled'])
})

it('restarts a page the system took under another screen once it is back in view, without blaming it', () => {
  const screen = mount()
  act(() => screen.page.onPainted())
  screen.show(false)
  act(() => screen.page.onLoadFailed('render-process-gone', true))
  act(() => screen.page.onLoadFailed('render-process-gone', true))
  act(() => {
    vi.advanceTimersByTime(60_000)
  })
  expect(screen.restarts).toHaveLength(0)
  screen.show(true)
  expect(screen.restarts).toHaveLength(1)
  expect(screen.reasons).toEqual([])
})
