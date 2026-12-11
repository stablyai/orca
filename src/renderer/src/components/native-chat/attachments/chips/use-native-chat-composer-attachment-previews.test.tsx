// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatPaneLifetime } from '../../pane/ownership/native-chat-pane-lifetime'
import type { NativeChatComposerImageAttachment } from './native-chat-image-attachment'
import { useNativeChatComposerAttachmentPreviews } from './use-native-chat-composer-attachment-previews'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const IMAGE_A: NativeChatComposerImageAttachment = { id: 'image-a', path: '/tmp/a.png' }
const NO_IMAGES: NativeChatComposerImageAttachment[] = []
const DRAFT_A = [IMAGE_A]

it('drops revoked previews when the slot swaps to another chat and back', async () => {
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  let hook: ReturnType<typeof useNativeChatComposerAttachmentPreviews> | undefined

  function Composer({ settled }: { settled: NativeChatComposerImageAttachment[] }) {
    hook = useNativeChatComposerAttachmentPreviews(settled, NO_IMAGES)
    return null
  }

  function Slot({ chat }: { chat: 'a' | 'b' }) {
    return (
      <NativeChatPaneLifetime isVisible conversationKey={`local:${chat}`}>
        <Composer settled={chat === 'a' ? DRAFT_A : NO_IMAGES} />
      </NativeChatPaneLifetime>
    )
  }

  const view = render(<Slot chat="a" />)
  act(() => hook?.setPreview(IMAGE_A.id, 'blob:preview-a'))
  expect(hook?.previews.get(IMAGE_A.id)).toBe('blob:preview-a')

  view.rerender(<Slot chat="b" />)
  await act(async () => {
    await Promise.resolve()
  })
  expect(revoke).toHaveBeenCalledWith('blob:preview-a')

  view.rerender(<Slot chat="a" />)
  await act(async () => {
    await Promise.resolve()
  })
  // The draft image falls back to its saved file instead of the revoked clipboard URL.
  expect(hook?.previews.get(IMAGE_A.id)).toBeUndefined()
})
