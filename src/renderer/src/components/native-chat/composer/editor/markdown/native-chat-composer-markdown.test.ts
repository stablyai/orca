// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { afterEach, expect, it, vi } from 'vitest'
import { nativeChatPromptExtensions } from '../native-chat-prompt-extensions'
import { promptTextContent } from '../native-chat-prompt-document-text'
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

it('renders inline link label and dimmed URL decorations while preserving plain Markdown text', async () => {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const editor = new Editor({
    element,
    extensions: nativeChatPromptExtensions()
  })
  configureComposerMarkdown(editor, { enabled: true, colorScheme: 'light', onPickLanguage: null })
  const text = 'for this [task](https://app.example.com/1/123) here'
  editor.commands.setContent(promptTextContent(text))
  await Promise.resolve()

  expect(editor.view.dom.querySelector('.nc-md-link')?.textContent).toBe('[task]')
  expect(editor.view.dom.querySelector('.nc-md-link-url')?.textContent).toBe(
    '(https://app.example.com/1/123)'
  )
  expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n')).toBe(text)

  configureComposerMarkdown(editor, { enabled: false, colorScheme: 'light', onPickLanguage: null })
  await Promise.resolve()

  expect(editor.view.dom.querySelector('.nc-md-link')).toBeNull()
  expect(editor.view.dom.querySelector('.nc-md-link-url')).toBeNull()
  expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n')).toBe(text)

  editor.destroy()
  element.remove()
})
