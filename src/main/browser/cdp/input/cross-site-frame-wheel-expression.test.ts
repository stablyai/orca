import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { frameWheelScrollExpression } from './cross-site-frame-wheel'

// Runs the frame wheel expression on a small fake DOM and checks which box it scrolls.

type Css = { overflowX: string; overflowY: string; direction: string }

type FakeNode = {
  tagName: string
  css: Css
  scrollTop: number
  scrollLeft: number
  scrollHeight: number
  clientHeight: number
  scrollWidth: number
  clientWidth: number
  clientLeft: number
  clientTop: number
  parentElement: FakeNode | null
  assignedSlot: null
  shadowRoot?: { elementFromPoint: (x: number, y: number) => FakeNode | null }
  contentDocument?: FakeDoc
  rootNode?: unknown
  getRootNode: () => unknown
  getBoundingClientRect: () => { left: number; top: number }
  scrollBy: ReturnType<typeof vi.fn>
}

type FakeDoc = {
  documentElement: FakeNode
  body: FakeNode
  scrollingElement: FakeNode
  defaultView: { scrollBy: ReturnType<typeof vi.fn> }
  elementFromPoint: ReturnType<typeof vi.fn>
}

function node(
  parent: FakeNode | null,
  overrides: Partial<Omit<FakeNode, 'css'>> & { css?: Partial<Css> } = {}
): FakeNode {
  const { css, ...rest } = overrides
  const n: FakeNode = {
    tagName: 'DIV',
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 100,
    clientHeight: 100,
    scrollWidth: 100,
    clientWidth: 100,
    clientLeft: 0,
    clientTop: 0,
    parentElement: parent,
    assignedSlot: null,
    getRootNode: () => n.rootNode,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    scrollBy: vi.fn(),
    ...rest,
    css: { overflowX: 'visible', overflowY: 'visible', direction: 'ltr', ...css }
  }
  return n
}

/** A document whose root and body do not scroll on their own; `hit` is what the point lands on. */
function doc(rootCss: Partial<Css> = {}): FakeDoc & { add: (parent?: FakeNode) => FakeNode } {
  const html = node(null, { tagName: 'HTML', css: rootCss })
  const body = node(html, { tagName: 'BODY' })
  const d: FakeDoc = {
    documentElement: html,
    body,
    scrollingElement: html,
    defaultView: { scrollBy: vi.fn() },
    elementFromPoint: vi.fn(() => body)
  }
  html.rootNode = d
  body.rootNode = d
  return { ...d, add: (parent = body) => Object.assign(node(parent), { rootNode: d }) }
}

function run(top: FakeDoc, dx: number, dy: number, at = { x: 50, y: 60 }): void {
  runInNewContext(frameWheelScrollExpression(at, dx, dy), {
    document: top,
    window: top.defaultView,
    getComputedStyle: (el: FakeNode) => ({ ...el.css, paddingLeft: '0px', paddingTop: '0px' })
  })
}

describe('frame wheel expression', () => {
  it('scrolls an RTL box left through its negative offsets', () => {
    const d = doc()
    const box = Object.assign(d.add(), {
      scrollWidth: 400,
      clientWidth: 100,
      css: { overflowX: 'auto', overflowY: 'visible', direction: 'rtl' }
    })
    d.elementFromPoint.mockReturnValue(box)
    run(d, -50, 0)
    expect(box.scrollBy).toHaveBeenCalledWith({ left: -50, behavior: 'instant' })
    expect(d.defaultView.scrollBy).not.toHaveBeenCalled()
  })

  it('leaves an RTL box at its left end to the viewport', () => {
    const d = doc()
    const box = Object.assign(d.add(), {
      scrollLeft: -300,
      scrollWidth: 400,
      clientWidth: 100,
      css: { overflowX: 'auto', overflowY: 'visible', direction: 'rtl' }
    })
    d.elementFromPoint.mockReturnValue(box)
    run(d, -50, 0)
    expect(box.scrollBy).not.toHaveBeenCalled()
    expect(d.defaultView.scrollBy).toHaveBeenCalledWith({ left: -50, behavior: 'instant' })
  })

  it('scrolls a box inside an open shadow root', () => {
    const d = doc()
    const host = d.add()
    const inner = node(null, {
      scrollHeight: 500,
      css: { overflowY: 'auto' },
      rootNode: { host }
    })
    host.shadowRoot = { elementFromPoint: () => inner }
    d.elementFromPoint.mockReturnValue(host)
    run(d, 0, 120)
    expect(inner.scrollBy).toHaveBeenCalledWith({ top: 120, behavior: 'instant' })
    expect(d.defaultView.scrollBy).not.toHaveBeenCalled()
  })

  it('scrolls a body that is its own scroll container', () => {
    const d = doc({ overflowX: 'hidden', overflowY: 'hidden' })
    Object.assign(d.body, {
      scrollHeight: 900,
      clientHeight: 100,
      css: { ...d.body.css, overflowY: 'auto' }
    })
    d.elementFromPoint.mockReturnValue(d.add())
    run(d, 0, 80)
    expect(d.body.scrollBy).toHaveBeenCalledWith({ top: 80, behavior: 'instant' })
    expect(d.defaultView.scrollBy).not.toHaveBeenCalled()
  })

  it('leaves a body whose overflow belongs to the viewport to the window', () => {
    const d = doc()
    Object.assign(d.body, {
      scrollHeight: 900,
      clientHeight: 100,
      css: { ...d.body.css, overflowY: 'auto' }
    })
    d.elementFromPoint.mockReturnValue(d.add())
    run(d, 0, 80)
    expect(d.body.scrollBy).not.toHaveBeenCalled()
    expect(d.defaultView.scrollBy).toHaveBeenCalledWith({ top: 80, behavior: 'instant' })
  })

  it('scrolls a box in a same-origin frame at the frame-local point', () => {
    const outer = doc()
    const inner = doc()
    const frame = Object.assign(outer.add(), {
      tagName: 'IFRAME',
      clientLeft: 2,
      clientTop: 3,
      contentDocument: inner,
      getBoundingClientRect: () => ({ left: 20, top: 30 })
    })
    outer.elementFromPoint.mockReturnValue(frame)
    const box = Object.assign(inner.add(), {
      scrollHeight: 500,
      css: { ...frame.css, overflowY: 'auto' }
    })
    inner.elementFromPoint.mockReturnValue(box)
    run(outer, 0, 40)
    expect(inner.elementFromPoint).toHaveBeenCalledWith(50 - 22, 60 - 33)
    expect(box.scrollBy).toHaveBeenCalledWith({ top: 40, behavior: 'instant' })
    expect(outer.defaultView.scrollBy).not.toHaveBeenCalled()
  })

  it('chains from a same-origin frame with no room to the box around it', () => {
    const outer = doc()
    const inner = doc()
    const around = Object.assign(outer.add(), { scrollHeight: 500, css: { overflowY: 'auto' } })
    const frame = Object.assign(outer.add(around), { tagName: 'IFRAME', contentDocument: inner })
    outer.elementFromPoint.mockReturnValue(frame)
    run(outer, 0, 40)
    expect(inner.defaultView.scrollBy).not.toHaveBeenCalled()
    expect(around.scrollBy).toHaveBeenCalledWith({ top: 40, behavior: 'instant' })
  })
})
