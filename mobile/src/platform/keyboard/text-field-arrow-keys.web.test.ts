// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { startKeepingArrowKeysInTextFields } from './text-field-arrow-keys.web'

function setCaret(node: Node, offset: number): void {
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const sel = document.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
}

function pressArrow(field: HTMLElement, key: string): boolean {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  field.dispatchEvent(event)
  return event.defaultPrevented
}

describe('startKeepingArrowKeysInTextFields (contenteditable)', () => {
  beforeAll(() => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36'
    })
    startKeepingArrowKeysInTextFields()
  })

  afterEach(() => document.body.replaceChildren())

  it('prevents edge arrows in empty, text, pill, leading-<br>, and multi-paragraph editors', () => {
    const field = document.createElement('div')
    field.contentEditable = 'true'
    field.tabIndex = 0
    document.body.append(field)
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    const lr = () => [pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]

    field.innerHTML = '<p><br></p>'
    setCaret(field.firstChild!, 0)
    expect(lr()).toEqual([true, true])

    field.innerHTML = '<p><span contenteditable="false">Nora</span> hi</p>'
    const p = field.firstChild!
    setCaret(p, 0)
    expect(lr()).toEqual([true, false])
    setCaret(p.childNodes[1], 0)
    expect(lr()).toEqual([false, false])
    setCaret(p.childNodes[1], 3)
    expect(lr()).toEqual([false, true])

    field.innerHTML = '<p><br></p><p><br></p>'
    setCaret(field.childNodes[0], 0)
    expect(lr()).toEqual([true, false])
    setCaret(field.childNodes[1], 0)
    expect(lr()).toEqual([false, true])

    field.innerHTML = '<p><br>hi</p>'
    setCaret(field.firstChild!, 0)
    expect(pressArrow(field, 'ArrowUp')).toBe(true)
    setCaret(field.firstChild!.childNodes[1], 0)
    expect(pressArrow(field, 'ArrowUp')).toBe(false)
  })
})
