import { describe, expect, it, vi } from 'vitest'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { createCustomEditorHost } from './plugin-custom-editor-host'

type PostedMessage = { event?: string; payload?: unknown }

function toPostedMessage(message: unknown): PostedMessage {
  if (typeof message !== 'object' || message === null) {
    return {}
  }
  return {
    event: 'event' in message && typeof message.event === 'string' ? message.event : undefined,
    payload: 'payload' in message ? message.payload : undefined
  }
}

function makeHost() {
  const posted: PostedMessage[] = []
  const host = createCustomEditorHost({
    getFrameWindow: () => ({
      postMessage: (message) => {
        posted.push(toPostedMessage(message))
      }
    }),
    getDocument: () => ({ text: 'hello', readOnly: true }),
    onEdit: vi.fn()
  })
  return { host, posted }
}

describe('createCustomEditorHost navigate', () => {
  it('queues locator until ready and delivers it after editor.document', () => {
    const { host, posted } = makeHost()
    const delivered = vi.fn()

    host.navigate('block-1', delivered)
    expect(posted).toEqual([])
    expect(delivered).not.toHaveBeenCalled()

    host.channel.onReady()
    expect(posted.map((entry) => entry.event)).toEqual([
      FRAME_EVENTS.editorDocument,
      FRAME_EVENTS.editorNavigate
    ])
    expect(posted[1]?.payload).toEqual({ locator: 'block-1' })
    expect(delivered).toHaveBeenCalledTimes(1)
  })

  it('delivers repeated navigation to the same locator when already ready', () => {
    const { host, posted } = makeHost()
    host.channel.onReady()
    posted.length = 0

    host.navigate('section-3')
    host.navigate('section-3')
    expect(posted).toEqual([
      expect.objectContaining({
        event: FRAME_EVENTS.editorNavigate,
        payload: { locator: 'section-3' }
      }),
      expect.objectContaining({
        event: FRAME_EVENTS.editorNavigate,
        payload: { locator: 'section-3' }
      })
    ])
  })

  it('drops queued navigation on reset', () => {
    const { host, posted } = makeHost()
    const delivered = vi.fn()

    host.navigate('block-9', delivered)
    host.reset()
    host.channel.onReady()

    expect(posted.map((entry) => entry.event)).toEqual([FRAME_EVENTS.editorDocument])
    expect(delivered).not.toHaveBeenCalled()
  })
})
