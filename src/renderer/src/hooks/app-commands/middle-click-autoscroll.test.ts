// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getMiddleClickAutoscrollScrollPosition,
  installMiddleClickAutoscroll
} from './middle-click-autoscroll'

type FrameCallback = (timestamp: number) => void

function stubAnimationFrames(): { runFrame: (timestamp: number) => void } {
  const pending = new Map<number, FrameCallback>()
  let nextId = 1
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextId++
    pending.set(id, callback as FrameCallback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    pending.delete(id)
  })
  return {
    runFrame: (timestamp: number) => {
      const callbacks = [...pending.values()]
      pending.clear()
      callbacks.forEach((callback) => callback(timestamp))
    }
  }
}

function setScrollGeometry(
  element: HTMLElement,
  geometry: { scrollHeight: number; clientHeight: number; scrollWidth: number; clientWidth: number }
): { scrollTop: () => number; scrollLeft: () => number } {
  let scrollTop = 0
  let scrollLeft = 0
  Object.defineProperties(element, {
    scrollHeight: { value: geometry.scrollHeight, configurable: true },
    clientHeight: { value: geometry.clientHeight, configurable: true },
    scrollWidth: { value: geometry.scrollWidth, configurable: true },
    clientWidth: { value: geometry.clientWidth, configurable: true },
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value
      },
      configurable: true
    },
    scrollLeft: {
      get: () => scrollLeft,
      set: (value: number) => {
        scrollLeft = value
      },
      configurable: true
    }
  })
  return { scrollTop: () => scrollTop, scrollLeft: () => scrollLeft }
}

function makeScroller(parent: HTMLElement = document.body): HTMLElement {
  const scroller = document.createElement('div')
  scroller.style.overflowY = 'auto'
  scroller.style.overflowX = 'auto'
  setScrollGeometry(scroller, {
    scrollHeight: 1000,
    clientHeight: 200,
    scrollWidth: 800,
    clientWidth: 400
  })
  parent.appendChild(scroller)
  return scroller
}

function dispatchMouse(
  type: string,
  target: Element,
  init: MouseEventInit & { button?: number }
): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function dispatchEscape(): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  )
}

function indicator(): Element | null {
  return document.querySelector('[data-middle-click-autoscroll-indicator]')
}

describe('middle-click autoscroll delta', () => {
  it('stays in the dead zone, scales with distance, caps frame time, and clamps at the edges', () => {
    const base = {
      anchorX: 100,
      anchorY: 100,
      scrollLeft: 0,
      scrollTop: 0,
      maxScrollLeft: 400,
      maxScrollTop: 800,
      elapsedMs: 1000
    }
    // Elapsed is capped at 32ms, so distance drives speed: 100px past the anchor is 92px live.
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 100, pointerY: 108 })
    ).toBeNull()
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 100, pointerY: 158 })
    ).toEqual({ scrollLeft: 0, scrollTop: (58 - 8) * 10 * 0.032 })
    expect(
      getMiddleClickAutoscrollScrollPosition({ ...base, pointerX: 100, pointerY: 200 })
    ).toEqual({ scrollLeft: 0, scrollTop: 92 * 10 * 0.032 })
    // Both axes move independently and clamp instead of overshooting.
    expect(
      getMiddleClickAutoscrollScrollPosition({
        ...base,
        scrollLeft: 100,
        scrollTop: 790,
        pointerX: 0,
        pointerY: 500
      })
    ).toEqual({ scrollLeft: 100 - 92 * 10 * 0.032, scrollTop: 800 })
    expect(
      getMiddleClickAutoscrollScrollPosition({
        ...base,
        scrollTop: 800,
        pointerX: 100,
        pointerY: 500
      })
    ).toBeNull()
    expect(
      getMiddleClickAutoscrollScrollPosition({
        ...base,
        pointerX: 100,
        pointerY: 200,
        elapsedMs: 0
      })
    ).toBeNull()
  })
})

describe('middle-click autoscroll installer', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    dispatchEscape()
    document.body.innerHTML = ''
  })

  it('anchors on middle press, scrolls toward the pointer, and cancels on Esc or any button', () => {
    const frames = stubAnimationFrames()
    const uninstall = installMiddleClickAutoscroll(window)
    const scroller = makeScroller()
    const content = document.createElement('span')
    scroller.appendChild(content)

    try {
      // Middle press shows the anchor and claims the gesture.
      const down = dispatchMouse('mousedown', content, { button: 1, clientX: 100, clientY: 100 })
      expect(down.defaultPrevented).toBe(true)
      expect(indicator()).not.toBeNull()

      frames.runFrame(0)
      dispatchMouse('mousemove', content, { button: 1, clientX: 100, clientY: 160 })
      frames.runFrame(16)
      expect(scroller.scrollTop).toBeCloseTo((60 - 8) * 10 * 0.016)
      frames.runFrame(32)
      expect(scroller.scrollTop).toBeCloseTo(2 * (60 - 8) * 10 * 0.016)

      // Releasing the middle button keeps autoscroll armed, like Chrome.
      dispatchMouse('mouseup', content, { button: 1, clientX: 100, clientY: 160 })
      const aux = dispatchMouse('auxclick', content, { button: 1, clientX: 100, clientY: 160 })
      expect(aux.defaultPrevented).toBe(true)
      expect(indicator()).not.toBeNull()

      // Back inside the dead zone stops the scroll without cancelling.
      dispatchMouse('mousemove', content, { clientX: 100, clientY: 104 })
      frames.runFrame(48)
      expect(scroller.scrollTop).toBeCloseTo(2 * (60 - 8) * 10 * 0.016)
      expect(indicator()).not.toBeNull()

      // Esc cancels for good.
      dispatchMouse('mousemove', content, { clientX: 100, clientY: 160 })
      dispatchEscape()
      expect(indicator()).toBeNull()
      const stoppedAt = scroller.scrollTop
      frames.runFrame(64)
      frames.runFrame(80)
      expect(scroller.scrollTop).toBe(stoppedAt)

      // A later middle press re-arms; the next middle press cancels and owns its follow-ups.
      dispatchMouse('mousedown', content, { button: 1, clientX: 100, clientY: 100 })
      expect(indicator()).not.toBeNull()
      const cancelDown = dispatchMouse('mousedown', content, {
        button: 1,
        clientX: 100,
        clientY: 100
      })
      expect(cancelDown.defaultPrevented).toBe(true)
      expect(indicator()).toBeNull()
      const cancelUp = dispatchMouse('mouseup', content, { button: 1, clientX: 100, clientY: 100 })
      const cancelAux = dispatchMouse('auxclick', content, {
        button: 1,
        clientX: 100,
        clientY: 100
      })
      expect(cancelUp.defaultPrevented).toBe(true)
      expect(cancelAux.defaultPrevented).toBe(true)
      expect(indicator()).toBeNull()

      // Any other button press also cancels, without being swallowed.
      dispatchMouse('mousedown', content, { button: 1, clientX: 100, clientY: 100 })
      expect(indicator()).not.toBeNull()
      const leftDown = dispatchMouse('mousedown', content, {
        button: 0,
        clientX: 100,
        clientY: 100
      })
      expect(leftDown.defaultPrevented).toBe(false)
      expect(indicator()).toBeNull()
    } finally {
      uninstall()
      scroller.remove()
    }
  })

  it('scrolls only the innermost scroller, including Monaco overflow-hidden scrollers', () => {
    const frames = stubAnimationFrames()
    const uninstall = installMiddleClickAutoscroll(window)
    const outer = makeScroller()
    const inner = makeScroller(outer)
    const content = document.createElement('span')
    inner.appendChild(content)
    const monaco = document.createElement('div')
    monaco.className = 'monaco-scrollable-element'
    monaco.style.overflow = 'hidden'
    setScrollGeometry(monaco, {
      scrollHeight: 1000,
      clientHeight: 200,
      scrollWidth: 400,
      clientWidth: 400
    })
    const monacoContent = document.createElement('span')
    monaco.appendChild(monacoContent)
    document.body.appendChild(monaco)

    try {
      dispatchMouse('mousedown', content, { button: 1, clientX: 60, clientY: 60 })
      frames.runFrame(0)
      dispatchMouse('mousemove', content, { clientX: 60, clientY: 120 })
      frames.runFrame(16)
      expect(inner.scrollTop).toBeGreaterThan(0)
      expect(outer.scrollTop).toBe(0)
      dispatchEscape()

      dispatchMouse('mousedown', monacoContent, { button: 1, clientX: 60, clientY: 60 })
      expect(indicator()).not.toBeNull()
      frames.runFrame(32)
      dispatchMouse('mousemove', monacoContent, { clientX: 60, clientY: 120 })
      frames.runFrame(48)
      expect(monaco.scrollTop).toBeGreaterThan(0)
    } finally {
      uninstall()
      outer.remove()
      monaco.remove()
    }
  })

  it('yields where middle-click already has a meaning and outside scrollable content', () => {
    const uninstall = installMiddleClickAutoscroll(window)
    const wrapInScroller = (build: (parent: HTMLElement) => HTMLElement): HTMLElement => {
      const scroller = makeScroller()
      const target = build(scroller)
      scroller.dataset.caseRoot = ''
      return target
    }
    const nested = (tag: string, setup?: (element: HTMLElement) => void) => {
      return (parent: HTMLElement): HTMLElement => {
        const wrapper = document.createElement(tag)
        if (setup) {
          setup(wrapper as HTMLElement)
        }
        const target = document.createElement('span')
        wrapper.appendChild(target)
        parent.appendChild(wrapper)
        return target
      }
    }
    const cases: { name: string; target: HTMLElement }[] = []
    try {
      cases.push(
        {
          name: 'link',
          target: wrapInScroller(
            nested('a', (element) => element.setAttribute('href', 'https://example.com'))
          )
        },
        { name: 'button', target: wrapInScroller(nested('button')) },
        {
          name: 'tab',
          target: wrapInScroller(nested('div', (element) => element.setAttribute('role', 'tab')))
        },
        {
          name: 'xterm',
          target: wrapInScroller(nested('div', (element) => element.classList.add('xterm')))
        },
        {
          name: 'editable',
          target: wrapInScroller(
            nested('div', (element) => element.setAttribute('contenteditable', 'true'))
          )
        }
      )
      const input = document.createElement('input')
      makeScroller().appendChild(input)
      cases.push({ name: 'input', target: input })

      for (const { name, target } of cases) {
        const down = dispatchMouse('mousedown', target, { button: 1, clientX: 20, clientY: 20 })
        expect(down.defaultPrevented, name).toBe(false)
        expect(indicator(), name).toBeNull()
      }

      // Modified middle-click keeps its existing meaning.
      const scroller = makeScroller()
      const content = document.createElement('span')
      scroller.appendChild(content)
      const modified = dispatchMouse('mousedown', content, {
        button: 1,
        ctrlKey: true,
        clientX: 20,
        clientY: 20
      })
      expect(modified.defaultPrevented).toBe(false)
      expect(indicator()).toBeNull()

      // No scrollable ancestor, no autoscroll.
      const plain = document.createElement('div')
      const plainContent = document.createElement('span')
      plain.appendChild(plainContent)
      document.body.appendChild(plain)
      const plainDown = dispatchMouse('mousedown', plainContent, {
        button: 1,
        clientX: 20,
        clientY: 20
      })
      expect(plainDown.defaultPrevented).toBe(false)
      expect(indicator()).toBeNull()
    } finally {
      uninstall()
      document.querySelectorAll('[data-case-root], div').forEach((element) => element.remove())
    }
  })
})
