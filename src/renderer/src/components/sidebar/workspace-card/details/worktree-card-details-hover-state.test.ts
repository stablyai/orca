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

  it('focuses the nearest focusable container when the trigger has no tab stop', () => {
    const invoker = mount(
      '<div role="listbox" tabindex="0"><div role="option"><span data-invoker>meta</span></div></div>'
    )
    expect(focusFallback(invoker)).toBe(document.querySelector('[role="listbox"]'))
  })
})
