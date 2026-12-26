import { describe, expect, it, vi } from 'vitest'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { postPluginFrameLocale } from './plugin-frame-locale'

describe('postPluginFrameLocale', () => {
  it('posts the locale as a frame event', () => {
    const postMessage = vi.fn()
    postPluginFrameLocale({ postMessage }, 'zh-CN')
    expect(postMessage).toHaveBeenCalledTimes(1)
    const [message, target] = postMessage.mock.calls[0]!
    expect(target).toBe('*')
    expect(message).toMatchObject({
      kind: 'evt',
      event: FRAME_EVENTS.locale,
      payload: { locale: 'zh-CN' }
    })
  })

  it('ignores a missing frame', () => {
    expect(() => postPluginFrameLocale(null, 'zh-CN')).not.toThrow()
  })
})
