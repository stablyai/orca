// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatReplyReveals } from './native-chat-reply-reveals'
import {
  documentHeldDrawnCount,
  markDocumentHeldDrawn,
  subscribeDocumentHeldDrawn
} from '../session/structured/read/document-viewer-visibility'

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

it('isolates held-drawn notifications per session and never evicts a subscribed session past 64 other chats', () => {
  const session = 'isolated-session'
  let renders = 0
  const { result, rerender, unmount } = renderHook(
    ({ rowKeys, loadedMessageIds }) => {
      renders += 1
      return useNativeChatReplyReveals('chat-isolated', rowKeys, loadedMessageIds, session)
    },
    { initialProps: rows('a1', 'a2') }
  )
  act(() => {
    markDocumentHeldDrawn(session)
    rerender(rows('a1', 'a2', 'a3'))
  })
  expect(result.current.begun.has('a3')).toBe(false)
  const countAfterOwnCatchup = documentHeldDrawnCount(session)
  const rendersAfterOwnCatchup = renders

  const ownListener = vi.fn()
  const undefinedListener = vi.fn()
  const unsubOwn = subscribeDocumentHeldDrawn(session, ownListener)
  const unsubUndefined = subscribeDocumentHeldDrawn(undefined, undefinedListener)

  // 70 other distinct sessions marking held-drawn must never notify or evict the subscribed session.
  act(() => {
    for (let index = 0; index < 70; index += 1) {
      markDocumentHeldDrawn(`unrelated-session-${index}`)
    }
  })
  expect(ownListener).not.toHaveBeenCalled()
  expect(undefinedListener).not.toHaveBeenCalled()
  expect(documentHeldDrawnCount(session)).toBe(countAfterOwnCatchup)
  expect(renders).toBe(rendersAfterOwnCatchup)

  // A live row arriving after 70 unrelated chats still begins pacing normally.
  rerender(rows('a1', 'a2', 'a3', 'a4'))
  expect(result.current.begun.has('a4')).toBe(true)

  // Same-session multiple listeners: unsubscribing one preserves the surviving callback, and repeated
  // unsubscribe is idempotent even after re-registering the same callback.
  const survivor = vi.fn()
  const unsubSurvivor = subscribeDocumentHeldDrawn(session, survivor)
  unsubOwn()
  const unsubReadded = subscribeDocumentHeldDrawn(session, ownListener)
  unsubOwn()
  act(() => markDocumentHeldDrawn(session))
  expect(survivor).toHaveBeenCalledTimes(1)
  expect(ownListener).toHaveBeenCalledTimes(1)

  // Active -> inactive -> active round-trip preserves the counter without losing it.
  const countBeforeRoundTrip = documentHeldDrawnCount(session)
  unsubSurvivor()
  unsubReadded()
  unsubUndefined()
  unmount()
  expect(documentHeldDrawnCount(session)).toBe(countBeforeRoundTrip)
  const roundTripListener = vi.fn()
  const unsubRoundTrip = subscribeDocumentHeldDrawn(session, roundTripListener)
  expect(documentHeldDrawnCount(session)).toBe(countBeforeRoundTrip)
  unsubRoundTrip()

  // After unsubscribing, no callbacks fire and inactive sessions stay strictly bounded <= 64.
  ownListener.mockClear()
  survivor.mockClear()
  roundTripListener.mockClear()
  markDocumentHeldDrawn(session)
  expect(ownListener).not.toHaveBeenCalled()
  expect(survivor).not.toHaveBeenCalled()
  expect(roundTripListener).not.toHaveBeenCalled()
  let keptInactive = documentHeldDrawnCount(session) > 0 ? 1 : 0
  for (let index = 0; index < 70; index += 1) {
    if (documentHeldDrawnCount(`unrelated-session-${index}`) > 0) {
      keptInactive += 1
    }
  }
  expect(keptInactive).toBeLessThanOrEqual(64)
})
