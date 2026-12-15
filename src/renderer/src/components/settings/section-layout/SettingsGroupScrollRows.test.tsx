// @vitest-environment happy-dom

import type React from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsGroup, SettingsGroupScrollRows } from './SettingsGroup'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function renderRows(count: number): HTMLElement {
  const rows = Array.from({ length: count }, (_, index) => (
    <div key={index} data-settings-row="" data-index={index}>
      Row {index + 1}
    </div>
  ))
  const { container } = render(
    <SettingsGroup title="List">
      <SettingsGroupScrollRows rowCount={rows.length} label="List">
        {rows}
      </SettingsGroupScrollRows>
    </SettingsGroup>
  )
  return container
}

it('renders five or fewer rows as plain card rows', () => {
  const container = renderRows(5)
  expect(container.querySelector('[data-settings-scroll-rows]')).toBeNull()
  const body = container.querySelector('[data-settings-group-body]')
  expect(body?.children).toHaveLength(5)
})

it('caps six or more rows in a scroller that keeps every row', () => {
  const container = renderRows(8)
  const wrapper = container.querySelector('[data-settings-scroll-rows]')
  const scroller = wrapper?.firstElementChild
  expect(scroller?.className).toContain('overflow-y-auto')
  expect(scroller?.className).toContain('scrollbar-sleek')
  expect(wrapper?.querySelectorAll('[data-settings-row]')).toHaveLength(8)
})

it('makes a capped list keyboard-scrollable only when its rows have nothing to focus', async () => {
  const list = (interactive: boolean): React.JSX.Element => (
    <SettingsGroup title="List">
      <SettingsGroupScrollRows rowCount={6} label="Agents list">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} data-settings-row="">
            {interactive ? <button type="button">Row {index + 1}</button> : `Row ${index + 1}`}
          </div>
        ))}
      </SettingsGroupScrollRows>
    </SettingsGroup>
  )
  const { container, rerender } = render(list(false))
  const scroller = container.querySelector<HTMLElement>('[data-settings-scroller]')
  await waitFor(() => expect(scroller?.getAttribute('tabindex')).toBe('0'))
  expect(scroller?.getAttribute('role')).toBe('group')
  expect(scroller?.getAttribute('aria-label')).toBe('Agents list')

  // Rows that gain a control hand Tab back to it, so the scroller leaves the tab order.
  rerender(list(true))
  await waitFor(() => expect(scroller?.hasAttribute('tabindex')).toBe(false))
  expect(scroller?.hasAttribute('role')).toBe(false)
  expect(scroller?.hasAttribute('aria-label')).toBe(false)
})

// Layout stub: each list row is as tall as its data-height and sits below its earlier siblings.
function stubRowLayout(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    let top = 0
    let height = 0
    if (this.hasAttribute('data-settings-row')) {
      height = Number(this.getAttribute('data-height') ?? 0)
      for (let row = this.previousElementSibling; row; row = row.previousElementSibling) {
        top += Number(row.getAttribute('data-height') ?? 0)
      }
    }
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 0,
      width: 0,
      height,
      x: 0,
      y: top,
      toJSON: () => ({})
    }
  })
}

// Resize observer stub that, like the real one, only reports elements it is observing.
function stubResizeObserver(): { resize: (...elements: Element[]) => void } {
  const observers: { callback: () => void; targets: Set<Element> }[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly entry: { callback: () => void; targets: Set<Element> }
      constructor(callback: () => void) {
        this.entry = { callback, targets: new Set() }
        observers.push(this.entry)
      }
      observe(target: Element): void {
        this.entry.targets.add(target)
      }
      unobserve(target: Element): void {
        this.entry.targets.delete(target)
      }
      disconnect(): void {
        this.entry.targets.clear()
      }
    }
  )
  return {
    resize: (...elements) => {
      for (const observer of observers) {
        if (elements.some((element) => observer.targets.has(element))) {
          observer.callback()
        }
      }
    }
  }
}

function sizedRows(heights: [key: string, height: number][]): React.JSX.Element[] {
  return heights.map(([key, height]) => (
    <div key={key} data-settings-row="" data-key={key} data-height={height}>
      Row {key}
    </div>
  ))
}

it('caps the scroller halfway down the sixth row as rows resize or are replaced', async () => {
  stubRowLayout()
  const { resize } = stubResizeObserver()
  // A taller row (wrapped, or with an install line) inside the first five raises the cap.
  const initial: [string, number][] = [
    ['a', 44],
    ['b', 44],
    ['c', 44],
    ['d', 62],
    ['e', 44],
    ['f', 44],
    ['g', 44],
    ['h', 44]
  ]
  const view = (heights: [string, number][]): React.JSX.Element => (
    <SettingsGroup title="List">
      <SettingsGroupScrollRows rowCount={heights.length} label="List">
        {sizedRows(heights)}
      </SettingsGroupScrollRows>
    </SettingsGroup>
  )
  const { container, rerender } = render(view(initial))
  const scroller = container.querySelector<HTMLElement>('[data-settings-scroll-rows] > div')
  const row = (key: string): HTMLElement => {
    const found = container.querySelector<HTMLElement>(`[data-key="${key}"]`)
    if (!found) {
      throw new Error(`no row ${key}`)
    }
    return found
  }
  // The sixth row starts at 238px; half of its 44px shows below the first five.
  expect(scroller?.style.maxHeight).toBe('260px')

  // Row c grows while row h shrinks by the same amount: the rows block keeps its size, but the
  // sixth row moves down, and the observer must see it through row c.
  row('c').setAttribute('data-height', '74')
  row('h').setAttribute('data-height', '14')
  resize(row('c'), row('h'))
  expect(scroller?.style.maxHeight).toBe('290px')

  // Replacing a row above the boundary moves the sixth row without any resize report.
  rerender(
    view([
      ['a', 44],
      ['b2', 90],
      ['c', 74],
      ['d', 62],
      ['e', 44],
      ['f', 44],
      ['g', 44],
      ['h', 14]
    ])
  )
  await waitFor(() => expect(scroller?.style.maxHeight).toBe('336px'))

  // The replacement row is observed from then on.
  row('b2').setAttribute('data-height', '50')
  resize(row('b2'))
  expect(scroller?.style.maxHeight).toBe('296px')

  // The sixth row's own height sets how much of it shows: it grows while row g shrinks, and the
  // observer must see it through row f.
  row('f').setAttribute('data-height', '80')
  row('g').setAttribute('data-height', '8')
  resize(row('f'), row('g'))
  expect(scroller?.style.maxHeight).toBe('314px')

  // While hidden (zero layout rects), the scroller does not clamp itself to 0px.
  for (const element of container.querySelectorAll('[data-settings-row]')) {
    element.setAttribute('data-height', '0')
  }
  resize(row('a'))
  expect(scroller?.style.maxHeight).toBe('')
})
