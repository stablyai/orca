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

  it('prevents edge arrows in empty, text, pill, and multi-paragraph contenteditable editors', () => {
    const field = document.createElement('div')
    field.contentEditable = 'true'
    field.tabIndex = 0
    document.body.append(field)
    field.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))

    // Empty ProseMirror paragraph with trailing <br>: both edges block.
    field.innerHTML = '<p><br></p>'
    setCaret(field.firstChild!, 0)
    expect([pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]).toEqual([true, true])

    // Pill + text: before pill blocks left only; mid-field allows both; end blocks right only.
    field.innerHTML = '<p><span contenteditable="false">Nora</span> hi</p>'
    const p = field.firstChild!
    setCaret(p, 0)
    expect([pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]).toEqual([true, false])
    setCaret(p.childNodes[1], 0)
    expect([pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]).toEqual([
      false,
      false
    ])
    setCaret(p.childNodes[1], 3)
    expect([pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]).toEqual([false, true])

    // Two empty lines: ArrowRight can move from line 1 to line 2; ArrowLeft back from line 2.
    field.innerHTML = '<p><br></p><p><br></p>'
    setCaret(field.childNodes[0], 0)
    expect([pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]).toEqual([true, false])
    setCaret(field.childNodes[1], 0)
    expect([pressArrow(field, 'ArrowLeft'), pressArrow(field, 'ArrowRight')]).toEqual([false, true])
  })
})
