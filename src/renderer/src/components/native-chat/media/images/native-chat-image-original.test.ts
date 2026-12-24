// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useNativeChatImagePreviews } from './native-chat-image-original'

it('keeps one gallery step per image and releases only the verdict of the unmounting reference', () => {
  const first = { type: 'image-ref' as const, path: '/first.png' }
  const repeated = { type: 'image-ref' as const, path: '/repeated.png' }
  const tiles = [
    { key: 'first', block: first, eligible: true },
    { key: 'repeated', block: repeated, eligible: true }
  ]
  const { result, unmount } = renderHook(() => useNativeChatImagePreviews(tiles))
  function register(src: string | null) {
    let dispose!: () => void
    act(() => {
      dispose = result.current.register('repeated', src)
    })
    return dispose
  }

  const removeFirstRejection = register(null)
  const removeSecondRejection = register(null)
  act(() => result.current.setViewing(0))
  expect(result.current.viewer.blocks).toEqual([first])

  act(removeFirstRejection)
  expect(result.current.viewer.blocks).toEqual([first])

  const removeSuccess = register('blob:validated')
  expect(result.current.viewer.blocks).toEqual([first, repeated])
  act(() => result.current.viewer.onIndexChange(1))
  expect(result.current.viewer.validatedSrc).toBe('blob:validated')
  act(() => result.current.viewer.onIndexChange(0))

  act(removeSuccess)
  expect(result.current.viewer.blocks).toEqual([first])
  act(removeSecondRejection)
  expect(result.current.viewer.blocks).toEqual([first, repeated])
  unmount()
})
