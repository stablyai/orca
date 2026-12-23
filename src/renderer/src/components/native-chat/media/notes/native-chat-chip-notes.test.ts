// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useNativeChatGeneratedImageAttach } from '../../paste/use-native-chat-generated-image-attach'

it('reads a drawn image’s bytes before it starts a chip, so a failed read leaves none', async () => {
  const startImageChip = vi.fn(() => ({ id: 'pending-1', reveal: () => {} }))
  const saveClipboardImage = vi.fn(async () => true)
  const { result } = renderHook(() =>
    useNativeChatGeneratedImageAttach(
      { startImageChip, saveClipboardImage, canPaste: () => true },
      () => ({ kind: 'local' })
    )
  )
  const image = new Blob(['png'], { type: 'image/png' })
  image.arrayBuffer = () => Promise.reject(new Error('Out of memory'))
  await expect(result.current(image)).rejects.toThrow('Out of memory')
  expect(startImageChip).not.toHaveBeenCalled()
})
