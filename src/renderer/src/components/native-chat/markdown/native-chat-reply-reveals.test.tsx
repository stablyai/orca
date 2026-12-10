// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useNativeChatReplyReveals } from './native-chat-reply-reveals'

afterEach(cleanup)

function rows(...keys: string[]) {
  return { rowKeys: keys, loadedMessageIds: new Set(keys) }
}

it('does not restart the reveal of a reply already shown when a reused surface returns to its chat', () => {
  const chatA = rows('a1', 'a2')
  const { result, rerender } = renderHook(
    ({ transcriptKey, rowKeys, loadedMessageIds }) =>
      useNativeChatReplyReveals(transcriptKey, rowKeys, loadedMessageIds),
    { initialProps: { transcriptKey: 'chat-a', ...chatA } }
  )
  rerender({ transcriptKey: 'chat-b', ...rows('b1', 'b2') })
  rerender({ transcriptKey: 'chat-a', ...chatA })
  expect(result.current.begun.has('a2')).toBe(false)

  rerender({ transcriptKey: 'chat-a', ...rows('a1', 'a2', 'a3') })
  expect(result.current.begun.has('a3')).toBe(true)
})
