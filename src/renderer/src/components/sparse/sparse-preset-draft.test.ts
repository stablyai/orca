// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { dismissVisibleSparsePresetEditor, focusSparseNameIfOwned } from './sparse-preset-draft'

function createButton(id: string, text: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.id = id
  button.textContent = text
  return button
}

describe('focusSparseNameIfOwned', () => {
  it('focuses the name input when focus is still inside an exiting popover', () => {
    document.body.replaceChildren()
    const trigger = createButton('trigger', 'Trigger')
    const popover = document.createElement('div')
    const popoverItem = createButton('popover-item', 'New preset')
    popover.append(popoverItem)

    const editor = document.createElement('section')
    editor.dataset.sparsePresetEditor = 'true'
    const input = document.createElement('input')
    input.value = 'preset'
    input.scrollIntoView = () => {}
    editor.append(input)

    document.body.append(trigger, popover, editor)

    popoverItem.focus()
    expect(document.activeElement).toBe(popoverItem)

    focusSparseNameIfOwned(input, trigger, popover)
    expect(document.activeElement).toBe(input)
  })

  it('does not steal focus when the user moved focus elsewhere', () => {
    document.body.replaceChildren()
    const other = createButton('other', 'Other')
    const trigger = createButton('trigger', 'Trigger')
    const popover = document.createElement('div')
    const popoverItem = createButton('popover-item', 'New preset')
    popover.append(popoverItem)

    const editor = document.createElement('section')
    editor.dataset.sparsePresetEditor = 'true'
    const input = document.createElement('input')
    input.value = 'preset'
    input.scrollIntoView = () => {}
    editor.append(input)

    document.body.append(other, trigger, popover, editor)

    other.focus()
    expect(document.activeElement).toBe(other)

    focusSparseNameIfOwned(input, trigger, popover)
    expect(document.activeElement).toBe(other)
  })
})

describe('dismissVisibleSparsePresetEditor', () => {
  it('does not dismiss an editor inside aria-hidden="true"', () => {
    document.body.replaceChildren()
    const container = document.createElement('div')
    const hiddenWrapper = document.createElement('div')
    hiddenWrapper.setAttribute('aria-hidden', 'true')
    const editor = document.createElement('section')
    editor.dataset.sparsePresetEditor = 'true'
    Object.defineProperty(editor, 'offsetParent', { value: container })
    editor.getBoundingClientRect = () => DOMRect.fromRect({ width: 200, height: 100 })

    hiddenWrapper.append(editor)
    container.append(hiddenWrapper)
    document.body.append(container)

    let dismissed = false
    editor.addEventListener('orca:dismiss-sparse-editor', () => {
      dismissed = true
    })

    expect(dismissVisibleSparsePresetEditor(container)).toBe(false)
    expect(dismissed).toBe(false)
  })
})
