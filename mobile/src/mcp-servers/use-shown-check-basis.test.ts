import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const list = vi.hoisted(() => {
  const state: {
    data: { checkBasis?: string } | undefined
    at: number
    options: { enabled?: boolean; refetchInterval?: number | false }[]
  } = { data: undefined, at: 0, options: [] }
  return state
})

vi.mock('../query/host-query', () => ({
  defineHostQuery: (definition: unknown) => definition,
  useHostQuery: (
    _query: unknown,
    _host: unknown,
    _target: unknown,
    _input: unknown,
    options: { enabled?: boolean; refetchInterval?: number | false }
  ) => {
    list.options.push(options)
    return { data: list.data, dataUpdatedAt: list.at, refetch: vi.fn() }
  }
}))

// The list's target and input, without the host screen's catalog (it reaches React Native).
vi.mock('../host-screen/catalog/host-list-queries', () => ({
  HOST_LIST_TARGET: { exec: 'local' },
  NO_HOST_LIST_INPUT: {}
}))

const { useShownCheckBasis } = await import('./mcp-check-basis')

describe('useShownCheckBasis', () => {
  let renderer: ReactTestRenderer | null = null
  let shown: ReturnType<typeof useShownCheckBasis> = { answered: () => {}, stale: false }

  function Harness() {
    shown = useShownCheckBasis('host-1', null)
    return null
  }

  async function render() {
    await act(async () => {
      if (renderer) {
        renderer.update(createElement(Harness))
      } else {
        renderer = create(createElement(Harness))
      }
    })
  }

  /** The check answers now: `ANSWERED_AT` on the fixed clock. */
  const ANSWERED_AT = 10_000
  async function answer(basis: string | undefined) {
    await act(async () => {
      shown.answered(basis)
    })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(ANSWERED_AT)
  })
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    list.data = undefined
    list.at = 0
    list.options.length = 0
    vi.useRealTimers()
  })

  it('drops a shown check once the host’s list, read after it, names other settings', async () => {
    list.data = { checkBasis: 'a' }
    list.at = 1
    await render()
    await answer('a')
    // While it shows, the host's settings are read again every minute.
    expect(list.options.at(-1)).toEqual({ enabled: true, refetchInterval: 60_000 })
    // The same settings, read again: it stays.
    list.at = ANSWERED_AT + 1
    await render()
    expect(shown.stale).toBe(false)
    // A settings change no notice told of: the next read names B.
    list.data = { checkBasis: 'b' }
    list.at = ANSWERED_AT + 2
    await render()
    expect(shown.stale).toBe(true)
    // Nothing shown any more, so no more reads.
    expect(list.options.at(-1)).toEqual({ enabled: false, refetchInterval: false })
    // The next check's answer shows again.
    await answer('b')
    expect(shown.stale).toBe(false)
  })

  it('never drops on a list read from before the check answered', async () => {
    list.data = { checkBasis: 'a' }
    list.at = 1
    await render()
    await answer('b')
    expect(shown.stale).toBe(false)
  })

  it('keeps a check that names no settings (an older host, Claude Code), reading nothing', async () => {
    await render()
    await answer(undefined)
    list.data = { checkBasis: 'b' }
    list.at = ANSWERED_AT + 1
    await render()
    expect(shown.stale).toBe(false)
    expect(list.options.at(-1)).toEqual({ enabled: false, refetchInterval: false })
  })
})
