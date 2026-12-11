// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { afterEach, describe, expect, it } from 'vitest'
import { nativeChatPromptExtensions } from './native-chat-prompt-extensions'

let editor: Editor | undefined
afterEach(() => {
  editor?.destroy()
  editor = undefined
  document.body.replaceChildren()
})

function mountEditor(): Editor {
  const element = document.createElement('div')
  document.body.append(element)
  editor = new Editor({ element, extensions: nativeChatPromptExtensions(), content: '<p>ab한</p>' })
  return editor
}

function keyDown(target: Editor, init: KeyboardEventInit): void {
  target.view.dom.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  )
}

// The IME composes the syllable and, as Gureum does, leaves it selected while it composes.
function composeSelected(target: Editor, from: number, to: number): void {
  target.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
  target.commands.setTextSelection({ from, to })
}

function imeEnter(target: Editor): void {
  keyDown(target, { key: 'Enter', keyCode: 229, isComposing: true })
}

// happy-dom has no CompositionEvent with data, so the event carries it as Chromium's does.
function compositionEnd(target: Editor, data: string): void {
  target.view.dom.dispatchEvent(
    Object.assign(new Event('compositionend', { bubbles: true }), { data })
  )
}

function shiftEnter(target: Editor): void {
  keyDown(target, { key: 'Enter', keyCode: 13, shiftKey: true })
}

function paragraphs(target: Editor): string[] {
  return target.state.doc.children.map((paragraph) => paragraph.textContent)
}

describe('an IME that commits on Enter with the syllable selected', () => {
  it('keeps the syllable when Shift+Enter follows the commit', () => {
    const target = mountEditor()
    composeSelected(target, 3, 4)
    imeEnter(target)
    compositionEnd(target, '한')
    shiftEnter(target)
    expect(paragraphs(target)).toEqual(['ab한', ''])
  })

  it('keeps the syllable when ProseMirror syncs the selection only after compositionend', async () => {
    const target = mountEditor()
    target.view.dom.dispatchEvent(new Event('compositionstart', { bubbles: true }))
    imeEnter(target)
    compositionEnd(target, '한')
    // As ProseMirror's own compositionend flush does: a microtask queued after the custom handlers.
    await Promise.resolve().then(() => target.commands.setTextSelection({ from: 3, to: 4 }))
    shiftEnter(target)
    expect(paragraphs(target)).toEqual(['ab한', ''])
  })

  it('leaves the selection alone when no IME Enter made the commit', () => {
    const target = mountEditor()
    composeSelected(target, 3, 4)
    compositionEnd(target, '한')
    shiftEnter(target)
    expect(paragraphs(target)).toEqual(['ab', ''])
  })

  it('leaves the selection alone when a letter key comes between the Enter and the commit', () => {
    const target = mountEditor()
    composeSelected(target, 3, 4)
    imeEnter(target)
    keyDown(target, { key: 'a', keyCode: 65 })
    compositionEnd(target, '한')
    shiftEnter(target)
    expect(paragraphs(target)).toEqual(['ab', ''])
  })

  it('leaves the selection alone when a pointerdown comes before the next Enter', () => {
    const target = mountEditor()
    composeSelected(target, 3, 4)
    imeEnter(target)
    compositionEnd(target, '한')
    target.view.dom.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    shiftEnter(target)
    expect(paragraphs(target)).toEqual(['ab', ''])
  })

  it('leaves a selection that is not the committed text alone', () => {
    const target = mountEditor()
    composeSelected(target, 2, 4)
    imeEnter(target)
    compositionEnd(target, '한')
    shiftEnter(target)
    expect(paragraphs(target)).toEqual(['a', ''])
  })
})
