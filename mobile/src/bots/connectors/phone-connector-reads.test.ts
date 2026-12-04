import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReadsAtMostEveryMinute } from './phone-connector-reads'

describe('useReadsAtMostEveryMinute', () => {
  let renderer: ReactTestRenderer | null = null
  let shown = -1

  function Harness({ reads }: { reads: number }) {
    shown = useReadsAtMostEveryMinute(reads)
    return null
  }

  async function render(reads: number) {
    await act(async () => {
      if (renderer) {
        renderer.update(createElement(Harness, { reads }))
      } else {
        renderer = create(createElement(Harness, { reads }))
      }
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    vi.useRealTimers()
  })

  it('reads a change inside the minute once the minute is up, with no later change', async () => {
    await render(0)
    await render(1)
    // The first change after mount passes at once.
    expect(shown).toBe(1)
    // A settings change 10 s later is held, not lost.
    await act(async () => {
      vi.advanceTimersByTime(10_000)
    })
    await render(2)
    expect(shown).toBe(1)
    await act(async () => {
      vi.advanceTimersByTime(50_000)
    })
    expect(shown).toBe(2)
  })

  it('reads a change and its reversal inside one minute once, at the latest count', async () => {
    await render(0)
    await render(1)
    // The route counts each notice: a settings change, then its reversal, a few seconds apart.
    await render(2)
    await render(3)
    expect(shown).toBe(1)
    await act(async () => {
      vi.advanceTimersByTime(60_000)
    })
    expect(shown).toBe(3)
  })
})
