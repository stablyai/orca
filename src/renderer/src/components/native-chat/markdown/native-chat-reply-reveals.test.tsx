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

it('does not mark newly arrived tail rows as begun on a held-drawn catch-up pass, but still marks later live rows', () => {
  const { result, rerender } = renderHook(
    ({ rowKeys, loadedMessageIds, heldDrawnCount }) =>
      useNativeChatReplyReveals('chat-catchup', rowKeys, loadedMessageIds, heldDrawnCount),
    { initialProps: { ...rows('a1', 'a2'), heldDrawnCount: 1 } }
  )
  // Warm catch-up release bumps heldDrawnCount and adds a new streaming tail row: must snap, not pace from 0.
  rerender({ ...rows('a1', 'a2', 'a3'), heldDrawnCount: 2 })
  expect(result.current.begun.has('a3')).toBe(false)

  // A subsequent live streaming tail row on the same heldDrawnCount still begins pacing normally.
  rerender({ ...rows('a1', 'a2', 'a3', 'a4'), heldDrawnCount: 2 })
  expect(result.current.begun.has('a4')).toBe(true)
})
