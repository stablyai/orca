// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installKeyboardFocusRings, QUIET_FOCUS_ATTRIBUTE } from './keyboard-focus-rings'

function button(label: string): HTMLButtonElement {
  const element = document.createElement('button')
  element.textContent = label
  document.body.append(element)
  return element
}

function key(name: string, init: KeyboardEventInit = {}): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }))
}

function press(element: Element): void {
  element.dispatchEvent(new Event('pointerdown', { bubbles: true }))
}

const quiet = (element: Element): boolean => element.hasAttribute(QUIET_FOCUS_ATTRIBUTE)

describe('keyboard focus rings', () => {
  let dispose: () => void

  beforeEach(() => {
    dispose = installKeyboardFocusRings()
  })

  afterEach(() => {
    dispose()
    document.body.replaceChildren()
  })

  it('quiets focus that Orca moves by itself', () => {
    const field = button('field')
    field.focus()
    expect(quiet(field)).toBe(true)
  })

  it('keeps the ring for Tab and arrow navigation', () => {
    const first = button('first')
    const second = button('second')
    key('Tab')
    first.focus()
    expect(quiet(first)).toBe(false)
    key('ArrowDown')
    second.focus()
    expect(quiet(second)).toBe(false)
  })

  it('quiets focus after a click, even when a key follows', () => {
    const bell = button('bell')
    press(bell)
    bell.focus()
    key('Escape')
    expect(quiet(bell)).toBe(true)
  })

  it('does not count Ctrl+Tab or Cmd+Tab as navigation', () => {
    const target = button('target')
    key('Tab', { ctrlKey: true })
    target.focus()
    expect(quiet(target)).toBe(true)
  })

  it('gives a keyboard-focused trigger its ring back when its menu closes', () => {
    const trigger = button('trigger')
    const item = button('item')
    key('Tab')
    trigger.focus()
    key('Enter')
    item.focus()
    key('Escape')
    trigger.focus()
    expect(quiet(trigger)).toBe(false)
  })

  it('quiets a returning trigger when a click came in between', () => {
    const trigger = button('trigger')
    const item = button('item')
    key('Tab')
    trigger.focus()
    item.focus()
    press(item)
    trigger.focus()
    expect(quiet(trigger)).toBe(true)
  })

  it('quiets a keyboard-focused element when it is clicked', async () => {
    const target = button('target')
    key('Tab')
    target.focus()
    expect(quiet(target)).toBe(false)
    press(target)
    await Promise.resolve()
    expect(quiet(target)).toBe(true)
  })
})
