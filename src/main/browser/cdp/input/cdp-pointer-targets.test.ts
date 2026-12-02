// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mobileTouchClickExpression } from './cdp-pointer-targets'

type Rect = { left: number; top: number; width: number; height: number }

function place(el: HTMLElement, { left, top, width, height }: Rect): void {
  el.getBoundingClientRect = () => new DOMRect(left, top, width, height)
}

// happy-dom has no layout, so hit testing returns the layers whose box contains the point, topmost first.
function stubHitTesting(layers: HTMLElement[]): void {
  const stack = (x: number, y: number): Element[] =>
    layers.filter((el) => {
      const r = el.getBoundingClientRect()
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
    })
  document.elementsFromPoint = (x, y) => stack(x, y)
  document.elementFromPoint = (x, y) => stack(x, y)[0] ?? null
}

function tap(x: number, y: number): unknown {
  return new Function(`return ${mobileTouchClickExpression(x, y, 14, true)}`)()
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('mobileTouchClickExpression', () => {
  it('does not activate a control covered by a non-clickable overlay', () => {
    const input = document.createElement('input')
    const modal = document.createElement('div')
    document.body.append(input, modal)
    place(input, { left: 0, top: 80, width: 400, height: 40 })
    place(modal, { left: 0, top: 0, width: 400, height: 300 })
    stubHitTesting([modal, input])
    const inputClick = vi.fn()
    input.addEventListener('click', inputClick)

    expect(tap(200, 100)).toEqual({ x: 200, y: 100, adjusted: false, handled: false })
    expect(inputClick).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(input)
  })

  it('retargets a tap in the gap between adjacent buttons to the nearer one', () => {
    const near = document.createElement('button')
    const far = document.createElement('button')
    const page = document.createElement('div')
    document.body.append(page, near, far)
    place(near, { left: 100, top: 100, width: 80, height: 30 })
    place(far, { left: 190, top: 100, width: 80, height: 30 })
    place(page, { left: 0, top: 0, width: 400, height: 300 })
    stubHitTesting([near, far, page])
    const nearClick = vi.fn()
    const farClick = vi.fn()
    near.addEventListener('click', nearClick)
    far.addEventListener('click', farClick)

    expect(tap(183, 115)).toEqual({ x: 179, y: 115, adjusted: true, handled: true })
    expect(nearClick).toHaveBeenCalledTimes(1)
    expect(farClick).not.toHaveBeenCalled()
  })
})
