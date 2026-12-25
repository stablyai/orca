// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useNativeChatImagePreviews } from './native-chat-image-original'
import { useNativeChatFollowedImage } from './native-chat-captured-image'
import type { ImageRef } from './transcript-image-source'

const block: ImageRef = { type: 'image-ref', path: '/host/agent-session-attachments/uuid/shot.png' }

describe('native chat image preview identities', () => {
  it('keeps setViewing stable while the image list identity is unchanged', () => {
    const images = [block]
    const { result, rerender } = renderHook(
      (props: { images: ImageRef[] }) => useNativeChatFollowedImage(props.images),
      { initialProps: { images } }
    )

    const first = result.current[1]
    rerender({ images })
    expect(result.current[1]).toBe(first)
  })

  it('keeps the preview open callback and register stable across renders with the same tiles', () => {
    const tiles = [{ block, key: 'tile-0', eligible: true }]
    const { result, rerender } = renderHook(() => useNativeChatImagePreviews(tiles))

    const firstSetViewing = result.current.setViewing
    const firstRegister = result.current.register
    rerender()

    expect(result.current.setViewing).toBe(firstSetViewing)
    expect(result.current.register).toBe(firstRegister)
  })
})
