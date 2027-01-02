// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import {
  readNativeChatImageAnnotate,
  registerNativeChatImageAnnotate
} from './native-chat-image-annotate'

it('offers Annotate for an image control and its children, until taken away', () => {
  const button = document.createElement('button')
  const image = document.createElement('img')
  button.append(image)
  document.body.append(button)
  const annotate = (): boolean => true
  registerNativeChatImageAnnotate(button, annotate)
  expect(readNativeChatImageAnnotate(image)).toBe(annotate)
  expect(readNativeChatImageAnnotate(document.body)).toBeUndefined()
  registerNativeChatImageAnnotate(button, undefined)
  expect(button.hasAttribute('data-native-chat-annotate-image')).toBe(false)
  expect(readNativeChatImageAnnotate(image)).toBeUndefined()
  button.remove()
})

it('ignores a null element and targets that are not elements', () => {
  expect(() => registerNativeChatImageAnnotate(null, () => true)).not.toThrow()
  expect(readNativeChatImageAnnotate(null)).toBeUndefined()
  expect(readNativeChatImageAnnotate(document)).toBeUndefined()
})
