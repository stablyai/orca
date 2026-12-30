import { describe, expect, it } from 'vitest'
import { NATIVE_CHAT_MEDIA_VIEWPORT_CLASS } from './native-chat-media-viewer-viewport-class'

describe('NativeChatMediaViewer viewport', () => {
  it('keeps text selection and touch gestures disabled while dragging a zoomed image', () => {
    const classes = NATIVE_CHAT_MEDIA_VIEWPORT_CLASS.split(/\s+/)
    expect(classes).toContain('select-none')
    expect(classes).toContain('touch-none')
    expect(classes).toContain('overflow-hidden')
  })
})
