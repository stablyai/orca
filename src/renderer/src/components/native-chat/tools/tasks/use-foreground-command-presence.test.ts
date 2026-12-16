// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { StructuredSessionRunningCommand } from '../../../../../../shared/agent-session/view/structured-session-foreground-commands'
import { useForegroundCommandPresence } from './use-foreground-command-presence'

const command = (id: string): StructuredSessionRunningCommand => ({
  id,
  title: `run ${id}`,
  titleIsCommand: true,
  startedAt: 0
})
const NONE: StructuredSessionRunningCommand[] = []

type Props = {
  commands: readonly StructuredSessionRunningCommand[]
  live?: boolean
  visible?: boolean
  moved?: ReadonlySet<string>
}

function mount(initial: Props) {
  return renderHook(
    ({ commands, live = true, visible = true, moved = new Set() }: Props) =>
      useForegroundCommandPresence(commands, {
        live,
        visible,
        movedToBackground: (id) => moved.has(id)
      }).map((shown) => shown.id),
    { initialProps: initial }
  )
}

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('shows after a second, never for a quicker command, and keeps no timer while idle', () => {
  const view = mount({ commands: NONE })
  expect(vi.getTimerCount()).toBe(0)

  view.rerender({ commands: [command('quick')] })
  advance(900)
  view.rerender({ commands: NONE })
  advance(2_000)
  expect(view.result.current).toEqual([])
  expect(vi.getTimerCount()).toBe(0)

  view.rerender({ commands: [command('build')] })
  advance(999)
  expect(view.result.current).toEqual([])
  expect(vi.getTimerCount()).toBe(1)
  advance(1)
  expect(view.result.current).toEqual(['build'])
  expect(vi.getTimerCount()).toBe(0)
})

it('lets a new command join at once and bridges a chain with the grace', () => {
  const view = mount({ commands: [command('build')] })
  advance(1_000)
  view.rerender({ commands: [command('build'), command('lint')] })
  expect(view.result.current).toEqual(['build', 'lint'])

  // Build ends; the next step starts inside the grace: the island never empties.
  view.rerender({ commands: NONE })
  advance(500)
  expect(view.result.current).toEqual(['build', 'lint'])
  expect(vi.getTimerCount()).toBe(1)
  view.rerender({ commands: [command('test')] })
  expect(view.result.current).toEqual(['test'])

  view.rerender({ commands: NONE })
  advance(599)
  expect(view.result.current).toEqual(['test'])
  advance(1)
  expect(view.result.current).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
})

it('clears at once when the turn ends or the command moves to the background', () => {
  const view = mount({ commands: [command('build')] })
  advance(1_000)
  view.rerender({ commands: NONE, live: false })
  expect(view.result.current).toEqual([])
  expect(vi.getTimerCount()).toBe(0)

  view.rerender({ commands: [command('serve')] })
  advance(1_000)
  view.rerender({ commands: NONE, moved: new Set(['serve']) })
  expect(view.result.current).toEqual([])
})

it('waits with no timer in a hidden pane and clears its timer on unmount', () => {
  const view = mount({ commands: [command('build')], visible: false })
  advance(5_000)
  expect(view.result.current).toEqual([])
  expect(vi.getTimerCount()).toBe(0)
  // Ran long enough while hidden: it shows as soon as the pane does.
  view.rerender({ commands: [command('build')], visible: true })
  advance(0)
  expect(view.result.current).toEqual(['build'])

  // A command that ends while hidden drops the latch: the next one still waits its second.
  view.rerender({ commands: NONE, visible: false })
  view.rerender({ commands: [command('lint')], visible: true })
  expect(view.result.current).toEqual([])
  advance(1_000)
  expect(view.result.current).toEqual(['lint'])

  view.rerender({ commands: NONE, visible: true })
  expect(vi.getTimerCount()).toBe(1)
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
