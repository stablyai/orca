// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR } from '../../../../src/shared/native-chat/input/selection/native-chat-select-all-boundary'
import {
  installNativeChatSelectAllBoundary,
  NATIVE_CHAT_SELECT_ALL_EVENT
} from './use-native-chat-select-all-boundary.web'

let uninstall: (() => void) | null = null

afterEach(() => {
  uninstall?.()
  uninstall = null
  document.body.replaceChildren()
  document.getSelection()?.removeAllRanges()
})

function selectNode(node: Node): void {
  const selection = document.getSelection()!
  const range = document.createRange()
  range.selectNodeContents(node)
  selection.removeAllRanges()
  selection.addRange(range)
  document.dispatchEvent(new Event('selectionchange'))
}

it('keeps Android Select all inside the message that started the selection', () => {
  document.body.innerHTML = `
    <article data-native-chat-select-all-boundary>
      <p>First user message.</p>
    </article>
    <article data-native-chat-select-all-boundary>
      <p>Assistant paragraph one.</p>
      <p>Assistant paragraph two.</p>
    </article>
    <article data-native-chat-select-all-boundary>
      <p>Adjacent user message.</p>
    </article>
    <div>Write a message</div>
  `
  uninstall = installNativeChatSelectAllBoundary(document)
  const messages = document.querySelectorAll(NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR)
  const target = messages[1]!.querySelector('p')!
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  selectNode(target.firstChild!)

  selectNode(document.body)
  document.dispatchEvent(new Event(NATIVE_CHAT_SELECT_ALL_EVENT))

  expect(document.getSelection()?.toString()).toContain('Assistant paragraph one.')
  expect(document.getSelection()?.toString()).toContain('Assistant paragraph two.')
  expect(document.getSelection()?.toString()).not.toContain('First user message.')
  expect(document.getSelection()?.toString()).not.toContain('Adjacent user message.')
  expect(document.getSelection()?.toString()).not.toContain('Write a message')
})

it('does not clamp ordinary handle dragging or Select all in an input', () => {
  document.body.innerHTML = `
    <article data-native-chat-select-all-boundary><p>Message body.</p></article>
    <p>Adjacent text.</p>
    <input value="Editable draft" />
  `
  uninstall = installNativeChatSelectAllBoundary(document)
  const messageText = document.querySelector('p')!.firstChild!
  messageText.parentElement!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  const crossMessage = document.createRange()
  crossMessage.setStart(messageText, 0)
  crossMessage.setEnd(document.querySelectorAll('p')[1]!.firstChild!, 'Adjacent text.'.length)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(crossMessage)
  document.dispatchEvent(new Event('selectionchange'))
  expect(document.getSelection()?.toString()).toContain('Adjacent text.')

  const input = document.querySelector('input')!
  input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  input.focus()
  input.select()
  document.dispatchEvent(new Event(NATIVE_CHAT_SELECT_ALL_EVENT))
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(input.value.length)
})
