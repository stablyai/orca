// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR } from '../../../../src/shared/native-chat/input/selection/native-chat-select-all-boundary'
import {
  installNativeChatSelectAllBoundary,
  NATIVE_CHAT_SELECT_ALL_BOUNDARY_ACTIVE_FRAME,
  NATIVE_CHAT_SELECT_ALL_BOUNDARY_INACTIVE_FRAME,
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
  const frames: string[] = []
  uninstall = installNativeChatSelectAllBoundary(document, (frame) => frames.push(frame))
  const messages = document.querySelectorAll(NATIVE_CHAT_SELECT_ALL_BOUNDARY_SELECTOR)
  const target = messages[1]!.querySelector('p')!
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  selectNode(target.firstChild!)
  expect(frames).toEqual([
    NATIVE_CHAT_SELECT_ALL_BOUNDARY_INACTIVE_FRAME,
    NATIVE_CHAT_SELECT_ALL_BOUNDARY_ACTIVE_FRAME
  ])

  const handled = !document.dispatchEvent(
    new Event(NATIVE_CHAT_SELECT_ALL_EVENT, { cancelable: true })
  )

  expect(handled).toBe(true)
  const copied = document.getSelection()?.toString()
  expect(copied).toContain('Assistant paragraph one.')
  expect(copied).toContain('Assistant paragraph two.')
  expect(copied).not.toContain('First user message.')
  expect(copied).not.toContain('Adjacent user message.')
  expect(copied).not.toContain('Write a message')
})

it('does not clamp ordinary handle dragging or Select all in an input', () => {
  document.body.innerHTML = `
    <article data-native-chat-select-all-boundary><p>Message body.</p></article>
    <p>Adjacent text.</p>
    <input value="Editable draft" />
  `
  const frames: string[] = []
  uninstall = installNativeChatSelectAllBoundary(document, (frame) => frames.push(frame))
  const messageText = document.querySelector('p')!.firstChild!
  messageText.parentElement!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  const crossMessage = document.createRange()
  crossMessage.setStart(messageText, 0)
  crossMessage.setEnd(document.querySelectorAll('p')[1]!.firstChild!, 'Adjacent text.'.length)
  document.getSelection()!.removeAllRanges()
  document.getSelection()!.addRange(crossMessage)
  document.dispatchEvent(new Event('selectionchange'))
  expect(document.getSelection()?.toString()).toContain('Adjacent text.')
  expect(frames.at(-1)).toBe(NATIVE_CHAT_SELECT_ALL_BOUNDARY_ACTIVE_FRAME)

  const input = document.querySelector('input')!
  input.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
  expect(frames.at(-1)).toBe(NATIVE_CHAT_SELECT_ALL_BOUNDARY_INACTIVE_FRAME)
  input.focus()
  input.select()
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(input.value.length)
})
