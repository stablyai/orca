// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { nudgePaneSplit } from './pane-split-nudge'

// Sizes are stubbed: happy-dom has no layout, and the step and clamp read only these rects.
function sized<T extends HTMLElement>(el: T, size: number): T {
  el.getBoundingClientRect = () => ({ width: size, height: size }) as DOMRect
  return el
}

function pane(size: number): HTMLElement {
  const el = sized(document.createElement('div'), size)
  el.className = 'pane'
  return el
}

/** `sideBySide` mirrors production: `.is-vertical` lays children in a row, `.is-horizontal` stacks them. */
function split(sideBySide: boolean, ...children: HTMLElement[]): HTMLElement {
  const el = document.createElement('div')
  el.className = `pane-split ${sideBySide ? 'is-vertical' : 'is-horizontal'}`
  children.forEach((child, index) => {
    if (index > 0) {
      const divider = document.createElement('div')
      divider.className = 'pane-divider'
      el.appendChild(divider)
    }
    el.appendChild(child)
  })
  const size = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
  return sized(el, size)
}

const flexOf = (...els: HTMLElement[]): string[] => els.map((el) => el.style.flex)

it('moves the divider on the side of the direction by 5% of the split', () => {
  const [a, b] = [pane(400), pane(600)]
  split(true, a, b)
  expect(nudgePaneSplit(b, 'left')).toEqual([a, b])
  expect(flexOf(a, b)).toEqual(['350 1 0%', '650 1 0%'])
})

it('uses the other divider at an edge, still moving it in the pressed direction', () => {
  const [a, b] = [pane(400), pane(600)]
  split(true, a, b)
  nudgePaneSplit(a, 'left')
  expect(flexOf(a, b)).toEqual(['350 1 0%', '650 1 0%'])
})

it('moves stacked dividers for up/down and side-by-side ones for left/right across axes', () => {
  const [a, b, c] = [pane(500), pane(300), pane(700)]
  const column = split(false, b, c)
  sized(column, 500)
  const row = sized(split(true, a, column), 1000)
  nudgePaneSplit(c, 'up')
  expect(flexOf(b, c)).toEqual(['275 1 0%', '725 1 0%'])
  nudgePaneSplit(c, 'right')
  expect(flexOf(a, column)).toEqual(['550 1 0%', '450 1 0%'])
  expect(row.style.flex).toBe('')
})

it('prefers an outer same-axis divider that lies in the pressed direction', () => {
  const [a, b, c] = [pane(500), pane(250), pane(250)]
  const inner = split(true, b, c)
  split(true, a, inner)
  nudgePaneSplit(b, 'left')
  expect(flexOf(a, inner, b, c)).toEqual(['450 1 0%', '550 1 0%', '', ''])
})

it('clamps at the drag minimum and then stops changing the layout', () => {
  const [a, b] = [pane(60), pane(940)]
  split(true, a, b)
  nudgePaneSplit(a, 'left')
  expect(flexOf(a, b)).toEqual(['50 1 0%', '950 1 0%'])
  sized(a, 50)
  sized(b, 950)
  expect(nudgePaneSplit(a, 'left')).toBeNull()
})

it('changes nothing when no split runs along the axis', () => {
  const [a, b] = [pane(400), pane(600)]
  split(true, a, b)
  expect(nudgePaneSplit(a, 'down')).toBeNull()
  expect(nudgePaneSplit(pane(100), 'left')).toBeNull()
  expect(flexOf(a, b)).toEqual(['', ''])
})
