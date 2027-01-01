import { describe, expect, it, vi } from 'vitest'
import { receiveNativeChatAppshot } from './native-chat-appshot-intake'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
const now = () => new Date('2026-12-16T10:20:30.000Z')

describe('receiveNativeChatAppshot', () => {
  it('attaches the PNG to the last used message box under an appshot file name', async () => {
    const attachGeneratedImage = vi.fn(async () => 'chip-1')
    const notify = vi.fn()
    await receiveNativeChatAppshot(
      { kind: 'image', png, width: 1, height: 1 },
      { destination: () => ({ attachGeneratedImage }), notify, now }
    )
    expect(attachGeneratedImage).toHaveBeenCalledWith(expect.any(Blob), {
      png,
      fileName: 'appshot-2026-12-16T10-20-30-000Z.png'
    })
    expect(notify).not.toHaveBeenCalled()
  })

  it('tells the person when no chat can take it', async () => {
    const notify = vi.fn()
    await receiveNativeChatAppshot(
      { kind: 'image', png, width: 1, height: 1 },
      { destination: () => null, notify, now }
    )
    expect(notify).toHaveBeenCalledTimes(1)

    const refused = vi.fn()
    await receiveNativeChatAppshot(
      { kind: 'image', png, width: 1, height: 1 },
      { destination: () => ({ attachGeneratedImage: async () => null }), notify: refused, now }
    )
    expect(refused).toHaveBeenCalledTimes(1)
  })

  it('explains a missing permission without touching the chat', async () => {
    const destination = vi.fn()
    const notify = vi.fn()
    await receiveNativeChatAppshot(
      { kind: 'unavailable', reason: 'permissions' },
      { destination, notify, now }
    )
    expect(destination).not.toHaveBeenCalled()
    expect(notify.mock.calls[0]?.[0]).toMatch(/Screen Recording/)
  })
})
