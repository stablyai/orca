// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeChatPromptExtensions } from '../native-chat-prompt-extensions'
import { configureComposerMarkdown } from './native-chat-composer-markdown'

afterEach(() => {
  vi.useRealTimers()
})

it('holds Markdown styling still across back-to-back IME compositions, then redraws', async () => {
  vi.useFakeTimers()
  const element = document.createElement('div')
  document.body.appendChild(element)
  let redrawsWhileComposing = 0
  const editor = new Editor({
    element,
    extensions: nativeChatPromptExtensions(),
    onTransaction: ({ editor: current, transaction }) => {
      if (current.view.composing && transaction.getMeta('composition') === undefined) {
        redrawsWhileComposing++
      }
    }
  })
  configureComposerMarkdown(editor, { enabled: true, colorScheme: 'light', onPickLanguage: null })
  await vi.runAllTimersAsync()
  const { view } = editor
  const composing = async (text: string, at: number, id: number): Promise<void> => {
    view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    // A redraw queued by the previous compositionend runs mid-composition.
    await vi.advanceTimersByTimeAsync(0)
    view.dispatch(view.state.tr.insertText(text, at).setMeta('composition', id))
    view.dom.dispatchEvent(new CompositionEvent('compositionend', { data: text }))
  }

  await composing('**한', 1, 1)
  await composing('글**', 4, 2)
  await vi.advanceTimersByTimeAsync(0)

  expect(redrawsWhileComposing).toBe(0)
  expect(view.dom.querySelector('.nc-md-strong')).not.toBeNull()
  editor.destroy()
  element.remove()
})

it('leaves the text node an IME types into alone after a bare #', async () => {
  vi.useFakeTimers()
  const element = document.createElement('div')
  document.body.appendChild(element)
  const editor = new Editor({ element, extensions: nativeChatPromptExtensions() })
  configureComposerMarkdown(editor, { enabled: true, colorScheme: 'light', onPickLanguage: null })
  await vi.runAllTimersAsync()
  const { view } = editor
  editor.commands.focus()
  view.dispatch(view.state.tr.insertText('#'))
  await vi.advanceTimersByTimeAsync(0)
  const line = view.dom.querySelector('p')!
  const typed = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()!
  // Browsers put a preedit straight into the DOM; ProseMirror reads it back.
  for (const text of ['#ㅎ', '#한', '#한ㄱ', '#한글']) {
    if (text === '#ㅎ' || text === '#한ㄱ') {
      view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    }
    typed.nodeValue = text
    document.getSelection()!.collapse(typed, text.length)
    await vi.advanceTimersByTimeAsync(0)
    expect(view.state.doc.textContent).toBe(text)
    expect(line.className).toBe('')
    expect([...line.childNodes]).toEqual([typed])
    if (text === '#한' || text === '#한글') {
      view.dom.dispatchEvent(new CompositionEvent('compositionend', { data: text.slice(-1) }))
    }
  }
  editor.destroy()
  element.remove()
})
