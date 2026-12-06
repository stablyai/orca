// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatSideChat } from './use-native-chat-side-chat'
import type { NativeChatForkSurface } from './use-native-chat-fork'

afterEach(cleanup)

function forkSurface(overrides: Partial<NativeChatForkSurface> = {}): NativeChatForkSurface {
  const surface = {
    support: { kind: 'known', fork: 'checkpoint', inheritedOriginal: false },
    pendingItemId: null,
    request: vi.fn(async () => ({ question: 'sent' as const })),
    contextFloorSequence: 0,
    forkableItemIds: new Set(['reply-1'])
  } satisfies Omit<NativeChatForkSurface, 'rowAction'>
  const merged = { ...surface, ...overrides }
  return { ...merged, rowAction: merged }
}

function renderSideChat(fork: NativeChatForkSurface) {
  const hook = renderHook(({ surface }) => useNativeChatSideChat(surface), {
    initialProps: { surface: fork }
  })
  // The transcript reports the finished reply a side chat forks through.
  act(() => hook.result.current!.reportForkPoint({ kind: 'ready', throughItemId: 'reply-1' }))
  return hook
}

it('says a fork is opening when the question is sent again while its side chat opens', async () => {
  const opening = forkSurface({ pendingItemId: 'reply-1' })
  const { result } = renderSideChat(opening)

  expect(result.current!.notReadyReason).toBe('Forking this chat…')
  await expect(result.current!.open('how to trigger the collapsing?')).resolves.toEqual({
    refused: 'Forking this chat…'
  })
  expect(opening.request).not.toHaveBeenCalled()
})

it('says side chats are not ready only while fork support is still unknown', async () => {
  const unknown = forkSurface({ support: { kind: 'unknown' } })
  const { result } = renderSideChat(unknown)

  await expect(result.current!.open('question')).resolves.toEqual({
    refused: 'Side chats are not ready yet. Try again in a moment.'
  })
})

it('opens a side chat through the newest finished reply', async () => {
  const ready = forkSurface()
  const { result } = renderSideChat(ready)

  expect(result.current!.notReadyReason).toBeNull()
  await expect(result.current!.open('question')).resolves.toEqual({ started: true })
  expect(ready.request).toHaveBeenCalledWith('reply-1', { question: 'question' })
})
