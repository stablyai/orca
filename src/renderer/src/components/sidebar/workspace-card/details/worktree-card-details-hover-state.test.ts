// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  restoreLinkActionFocus,
  useWorktreeCardDetailsHoverControl
} from './worktree-card-details-hover-state'

afterEach(() => {
  document.body.replaceChildren()
})

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  return document.querySelector<HTMLElement>('[data-invoker]')!
}

function hoverControl(invoker: HTMLElement) {
  const { result } = renderHook(() => useWorktreeCardDetailsHoverControl())
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hover triggers register any element through this anchor-typed ref.
  result.current.registerInvoker(invoker as HTMLAnchorElement)
  return result.current
}

function focusFallback(invoker: HTMLElement): Element | null {
  hoverControl(invoker).focusInvoker()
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
})

describe('link chooser focus return in the sidebar workspace list', () => {
  type Title = 'enabled' | 'disabled' | 'missing'
  type Row = { id: string; selected?: boolean; title?: Title; invoker?: boolean }

  // A classic row: its title is a sibling of the metadata hover trigger, inside the same option.
  const option = ({ id, selected = false, title = 'enabled', invoker = false }: Row): string => {
    const tabStop = title === 'enabled' ? ' tabindex="0"' : ''
    const titleHtml =
      title === 'missing' ? '' : `<span data-worktree-title-inline-rename=""${tabStop}>${id}</span>`
    const trigger = `<div ${invoker ? 'data-invoker' : ''}><span>meta</span></div>`
    return `<div role="option" id="${id}" aria-selected="${selected}">${titleHtml}${trigger}</div>`
  }

  /** Workspace A is active and selected; B is pinned and also listed in its group. */
  function sidebar(rows: Row[], activeRow: string | null = 'a'): HTMLElement {
    const active = activeRow ? ` aria-activedescendant="${activeRow}"` : ''
    const invoker = mount(
      `<div role="listbox" tabindex="0" aria-label="Worktrees" data-list="workspaces"${active}>` +
        `${rows.map(option).join('')}</div>` +
        '<div role="listbox" tabindex="0" aria-label="Other" data-list="other"></div>'
    )
    listbox().scrollTop = 40
    return invoker
  }
  const listbox = () => document.querySelector<HTMLElement>('[data-list="workspaces"]')!
  const titleOf = (id: string) =>
    document.getElementById(id)!.querySelector('[data-worktree-title-inline-rename]')
  const listState = () => ({
    selected: Array.from(document.querySelectorAll('[aria-selected="true"]')).map((row) => row.id),
    activeRow: listbox().getAttribute('aria-activedescendant'),
    scrollTop: listbox().scrollTop
  })
  const unchanged = { selected: ['a'], activeRow: 'a', scrollTop: 40 }
  const rowsWithInvoker = (invoking: string, rows: Row[]): Row[] =>
    rows.map((row) => ({ ...row, invoker: row.id === invoking }))
  const both: Row[] = [{ id: 'pinned-b' }, { id: 'a', selected: true }, { id: 'grouped-b' }]

  it('returns to the link itself while it is still shown', () => {
    const invoker = sidebar(rowsWithInvoker('grouped-b', both))
    const control = hoverControl(invoker)
    const link = document.createElement('a')
    link.href = 'https://example.com/'
    document.body.append(link)
    restoreLinkActionFocus(link, link.getAttribute('href'), control.focusInvoker)
    expect(document.activeElement).toBe(link)
  })

  for (const invoking of ['pinned-b', 'grouped-b']) {
    it(`returns to the title of the ${invoking} copy that opened it, with the list unchanged`, () => {
      const invoker = sidebar(rowsWithInvoker(invoking, both))
      const control = hoverControl(invoker)
      // The link's hover card is gone.
      restoreLinkActionFocus(document.createElement('a'), null, control.focusInvoker)
      expect(document.activeElement).toBe(titleOf(invoking))
      expect(listState()).toEqual(unchanged)
    })
  }

  it("returns to the pinned copy's title while its group, with the other copy, is collapsed", () => {
    const invoker = sidebar(
      rowsWithInvoker('pinned-b', [{ id: 'pinned-b' }, { id: 'a', selected: true }])
    )
    expect(focusFallback(invoker)).toBe(titleOf('pinned-b'))
    expect(listState()).toEqual(unchanged)
  })

  for (const title of ['disabled', 'missing'] as const) {
    it(`returns to the list, keeping its active row, when the row's title is ${title}`, () => {
      const invoker = sidebar(
        rowsWithInvoker('grouped-b', [
          { id: 'a', selected: true },
          { id: 'grouped-b', title }
        ])
      )
      expect(focusFallback(invoker)).toBe(listbox())
      expect(listState()).toEqual(unchanged)
    })
  }

  it('returns to its own list, not another, when the invoking row was removed', () => {
    const invoker = sidebar(rowsWithInvoker('grouped-b', both))
    const control = hoverControl(invoker)
    document.getElementById('grouped-b')!.remove()
    control.focusInvoker()
    expect(document.activeElement).toBe(listbox())
    expect(listState()).toEqual(unchanged)
  })

  it('returns to its own list after the removed row unregistered its trigger', () => {
    const invoker = sidebar(rowsWithInvoker('grouped-b', both))
    const control = hoverControl(invoker)
    document.getElementById('grouped-b')!.remove()
    control.registerInvoker(null)
    control.focusInvoker()
    expect(document.activeElement).toBe(listbox())
  })

  it('focuses the list itself, to announce its label, when it has no active row', () => {
    const invoker = sidebar(
      rowsWithInvoker('grouped-b', [{ id: 'a' }, { id: 'grouped-b', title: 'disabled' }]),
      null
    )
    expect(focusFallback(invoker)).toBe(listbox())
    expect(listbox().hasAttribute('aria-activedescendant')).toBe(false)
  })

  it('leaves focus alone once the list itself is gone', () => {
    const invoker = sidebar(rowsWithInvoker('grouped-b', both))
    const control = hoverControl(invoker)
    listbox().remove()
    control.focusInvoker()
    expect(document.activeElement).toBe(document.body)
  })
})
