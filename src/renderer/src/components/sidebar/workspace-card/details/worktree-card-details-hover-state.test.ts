// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'

afterEach(() => {
  document.body.replaceChildren()
})

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.querySelector<HTMLElement>('[data-invoker]')!
}

function focusFallback(invoker: HTMLElement): Element | null {
  const { result } = renderHook(() => useWorktreeCardDetailsHoverControl())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hover triggers register any element through this anchor-typed ref.
  result.current.registerInvoker(invoker as HTMLAnchorElement)
  result.current.focusInvoker()
  return document.activeElement
}

describe('hover trigger focus fallback', () => {
  it('focuses a focusable trigger itself', () => {
    const invoker = mount('<a data-invoker href="#">row</a>')
    expect(focusFallback(invoker)).toBe(invoker)
  })

  it("focuses a plain row's own tab stop, as an Activity row's activation button", () => {
    const invoker = mount(
      '<div data-invoker role="listitem"><span>x</span><button>Task</button></div>'
    )
    expect(focusFallback(invoker)).toBe(invoker.querySelector('button'))
  })

  it('skips a hidden tab stop inside the trigger', () => {
    const invoker = mount(
      '<div data-invoker><span hidden><button>Hidden</button></span><button>Shown</button></div>'
    )
    expect(focusFallback(invoker)).toBe(invoker.querySelectorAll('button')[1])
  })

  it('focuses the nearest focusable container when the trigger has no tab stop', () => {
    const invoker = mount('<div tabindex="0" data-panel><span data-invoker>meta</span></div>')
    expect(focusFallback(invoker)).toBe(document.querySelector('[data-panel]'))
  })

  // A pinned workspace also listed in its group renders two options for one worktree.
  const listbox = (activeRow: string | null, invokingRow: string) =>
    mount(
      `<div role="listbox" tabindex="0" ${activeRow ? `aria-activedescendant="${activeRow}"` : ''}>` +
        `<div role="option" id="pinned"><span ${invokingRow === 'pinned' ? 'data-invoker' : ''}>meta</span></div>` +
        `<div role="option" id="grouped"><span ${invokingRow === 'grouped' ? 'data-invoker' : ''}>meta</span></div>` +
        '</div>'
    )
  const activeRow = () => document.activeElement?.getAttribute('aria-activedescendant')

  it('returns to the listbox when its active row is the invoking row', () => {
    const invoker = listbox('grouped', 'grouped')
    expect(focusFallback(invoker)).toBe(document.querySelector('[role="listbox"]'))
    expect(activeRow()).toBe(invoker.closest('[role="option"]')!.id)
  })

  it("returns to the row that was active from another row, even the same worktree's other copy", () => {
    const invoker = listbox('pinned', 'grouped')
    expect(focusFallback(invoker)).toBe(document.querySelector('[role="listbox"]'))
    expect(activeRow()).toBe('pinned')
  })

  it('leaves focus alone when the listbox has no active row', () => {
    const invoker = listbox(null, 'grouped')
    expect(focusFallback(invoker)).toBe(document.body)
  })
})
