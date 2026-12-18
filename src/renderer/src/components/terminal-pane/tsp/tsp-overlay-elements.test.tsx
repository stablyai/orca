// @vitest-environment happy-dom
import { act, cleanup, fireEvent } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TSP_OVERLAY_ELEMENTS } from './tsp-overlay-elements'
import { renderTspFixture } from './tsp-static-document.test-fixture'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('overlay', () => {
  it('draws its head and end child, and sends `outside` from the modal backdrop', () => {
    const view = renderTspFixture(
      {
        id: 'ov',
        k: 'overlay',
        p: { head: 'Add MCP server', modal: true, end: 'x', actions: { outside: 'dismiss' } },
        c: [
          { id: 'x', k: 'text', p: { text: 'end-slot' } },
          { id: 'body', k: 'text', p: { text: 'body-slot' } }
        ]
      },
      TSP_OVERLAY_ELEMENTS
    )
    expect(view.getByRole('dialog', { name: 'Add MCP server' })).toBeTruthy()
    expect(view.getByText('end-slot')).toBeTruthy()
    fireEvent.click(view.getByText('body-slot'))
    expect(view.events).toEqual([])
    fireEvent.click(view.container.querySelector('[data-tsp-id="ov"]')!)
    expect(view.events).toEqual([{ ev: 'action', id: 'ov', act: 'dismiss' }])
  })
})

describe('toast', () => {
  it('sends its action from the button and goes away', () => {
    const view = renderTspFixture(
      { id: 't', k: 'toast', p: { text: 'Session archived', action: 'undo' } },
      TSP_OVERLAY_ELEMENTS
    )
    fireEvent.click(view.getByRole('button', { name: 'Undo' }))
    expect(view.events).toEqual([{ ev: 'action', id: 't', act: 'undo' }])
    expect(view.queryByText('Session archived')).toBeNull()
  })

  it('hides itself after `ttl`', () => {
    vi.useFakeTimers()
    const view = renderTspFixture(
      { id: 't', k: 'toast', p: { text: 'Copied', ttl: 2000 } },
      TSP_OVERLAY_ELEMENTS,
      { receivedAt: Date.now() }
    )
    expect(view.getByText('Copied')).toBeTruthy()
    act(() => {
      vi.advanceTimersByTime(2100)
    })
    expect(view.queryByText('Copied')).toBeNull()
  })
})
