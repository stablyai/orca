// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createHoverPreviewCache } from './native-chat-hover-preview-cache'
import { useNativeChatHoverPreview } from './use-native-chat-hover-preview'

afterEach(cleanup)

it('keeps a failed hover read visible until a fresh shared result reaches the card', async () => {
  const cache = createHoverPreviewCache<string>({ freshMs: 60_000, maxEntries: 4 })
  await cache.load('pr', async () => 'open')
  cache.expire('pr')
  const { result } = renderHook(() =>
    useNativeChatHoverPreview(
      'pr',
      () => cache.read('pr'),
      () => cache.load('pr', async () => null),
      (listener) => cache.subscribe('pr', listener)
    )
  )

  await act(async () => {})
  expect(result.current.state).toEqual({ status: 'failed' })
  await act(() => cache.load('pr', async () => 'merged'))
  expect(result.current.state).toEqual({ status: 'ready', value: 'merged' })
})
