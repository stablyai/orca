// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { bindAgentRailScroll } from './AgentPickerAgentRail'

let settle: () => void = () => {}
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(callback: () => void) {
      settle = callback
    }
    observe() {}
    disconnect() {}
  }
)

// A rail 100px tall over 300px of 30px agents, with layout the test controls.
function railFixture() {
  const rail = document.createElement('div')
  let top = 0
  const box = { height: 100 }
  Object.defineProperties(rail, {
    scrollTop: {
      get: () => top,
      set: (value: number) => {
        top = Math.max(0, Math.min(value, 300 - box.height))
      }
    },
    clientHeight: { get: () => box.height },
    scrollHeight: { get: () => 300 }
  })
  const tabs = Array.from({ length: 10 }, (_, index) => {
    const tab = document.createElement('button')
    tab.setAttribute('role', 'tab')
    tab.setAttribute('aria-selected', String(index === 0))
    Object.defineProperties(tab, { offsetTop: { value: index * 30 }, offsetHeight: { value: 30 } })
    rail.append(tab)
    return tab
  })
  document.body.append(rail)
  const unbind = bindAgentRailScroll(rail)
  const userScroll = (to: number) => {
    rail.dispatchEvent(new Event('wheel'))
    rail.scrollTop = to
    rail.dispatchEvent(new Event('scroll'))
  }
  const resize = (height: number) => {
    box.height = height
    rail.scrollTop = top
    rail.dispatchEvent(new Event('scroll'))
    settle()
  }
  return { rail, tabs, unbind, userScroll, resize, box }
}

afterEach(() => {
  document.body.replaceChildren()
})

it('keeps the user offset across a resize clamp and a focus reveal in the same gesture', () => {
  const { rail, tabs, unbind, userScroll, resize } = railFixture()
  userScroll(80)
  rail.dispatchEvent(new Event('wheel'))
  resize(260)
  expect(rail.scrollTop).toBe(40)
  resize(100)
  expect(rail.scrollTop).toBe(80)

  rail.dispatchEvent(new Event('wheel'))
  tabs[0].dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  rail.scrollTop = 0
  rail.dispatchEvent(new Event('scroll'))
  settle()
  expect(rail.scrollTop).toBe(80)
  unbind?.()
})

it('reveals a newly selected agent after a wheel that moved nothing', async () => {
  const { rail, tabs, unbind } = railFixture()
  rail.dispatchEvent(new Event('wheel'))
  tabs[0].setAttribute('aria-selected', 'false')
  tabs[8].setAttribute('aria-selected', 'true')
  await new Promise((resolve) => setTimeout(resolve))
  expect(rail.scrollTop).toBe(190)
  unbind?.()
})

it('keeps the user offset when a wheel past the end lands before a reveal scroll', () => {
  const { rail, tabs, unbind, userScroll } = railFixture()
  userScroll(40)
  tabs[9].dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
  rail.scrollTop = 200
  rail.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }))
  rail.dispatchEvent(new Event('scroll'))
  settle()
  expect(rail.scrollTop).toBe(40)
  unbind?.()
})

it('records the first scroll after a resize that moved nothing', () => {
  const { rail, unbind, userScroll, box } = railFixture()
  box.height = 120
  settle()
  userScroll(30)
  box.height = 100
  settle()
  expect(rail.scrollTop).toBe(30)
  unbind?.()
})

it('keeps recording a scrollbar drag across a layout settle', () => {
  const { rail, unbind } = railFixture()
  rail.dispatchEvent(new Event('pointerdown'))
  rail.scrollTop = 40
  rail.dispatchEvent(new Event('scroll'))
  settle()
  rail.scrollTop = 90
  rail.dispatchEvent(new Event('scroll'))
  settle()
  expect(rail.scrollTop).toBe(90)
  unbind?.()
})

it("never saves the rail's own reveal during a scrollbar drag", () => {
  const { rail, tabs, unbind, box } = railFixture()
  tabs[0].focus()
  rail.dispatchEvent(new Event('pointerdown'))
  rail.scrollTop = 80
  rail.dispatchEvent(new Event('scroll'))
  box.height = 120
  settle()
  rail.dispatchEvent(new Event('scroll'))
  document.dispatchEvent(new Event('pointerup'))
  tabs[0].blur()
  box.height = 100
  settle()
  expect(rail.scrollTop).toBe(80)
  unbind?.()
})

it('arms on a wheel that can still move the rail its last pixel', () => {
  const { rail, unbind, userScroll } = railFixture()
  userScroll(199)
  settle()
  rail.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 }))
  rail.scrollTop = 200
  rail.dispatchEvent(new Event('scroll'))
  settle()
  expect(rail.scrollTop).toBe(200)
  unbind?.()
})

it("keeps the rail's own reveal unsaved when a second settle lands before its scroll", () => {
  const { rail, tabs, unbind, box } = railFixture()
  tabs[0].focus()
  rail.dispatchEvent(new Event('pointerdown'))
  rail.scrollTop = 80
  rail.dispatchEvent(new Event('scroll'))
  box.height = 120
  settle()
  settle()
  rail.dispatchEvent(new Event('scroll'))
  document.dispatchEvent(new Event('pointerup'))
  tabs[0].blur()
  box.height = 100
  settle()
  expect(rail.scrollTop).toBe(80)
  unbind?.()
})
