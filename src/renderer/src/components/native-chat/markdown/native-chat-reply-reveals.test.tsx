// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useNativeChatReplyReveals } from './native-chat-reply-reveals'
import { markDocumentHeldDrawn } from '../session/structured/read/document-viewer-visibility'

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
    ({ rowKeys, loadedMessageIds }) =>
      useNativeChatReplyReveals('chat-catchup', rowKeys, loadedMessageIds, 'held-session'),
    { initialProps: rows('a1', 'a2') }
  )
  // The warm catch-up release marks its text drawn and adds a new streaming tail row in one render.
  act(() => {
    markDocumentHeldDrawn('held-session')
    rerender(rows('a1', 'a2', 'a3'))
  })
  expect(result.current.begun.has('a3')).toBe(false)

  // A later live streaming tail row still begins pacing normally.
  rerender(rows('a1', 'a2', 'a3', 'a4'))
  expect(result.current.begun.has('a4')).toBe(true)

  // A catch-up that brought no rows must not make the next live row draw at once.
  act(() => markDocumentHeldDrawn('held-session'))
  rerender(rows('a1', 'a2', 'a3', 'a4', 'a5'))
  expect(result.current.begun.has('a5')).toBe(true)
})
