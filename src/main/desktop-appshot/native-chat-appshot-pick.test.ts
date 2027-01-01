import { describe, expect, it } from 'vitest'
import { nativeChatAppshotPayloadFromPick } from './native-chat-appshot-pick'

const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0xff, 0x7f, 1]
const PNG = Buffer.from(PNG_BYTES).toString('base64')

describe('nativeChatAppshotPayloadFromPick', () => {
  it('returns null for a cancelled pick so nothing is attached', () => {
    expect(nativeChatAppshotPayloadFromPick({ kind: 'cancelled' })).toBeNull()
  })

  it('decodes a window image into PNG bytes', () => {
    const payload = nativeChatAppshotPayloadFromPick({
      kind: 'image',
      png: PNG,
      width: 2,
      height: 3
    })
    expect(payload).toEqual({
      kind: 'image',
      png: new Uint8Array(PNG_BYTES),
      width: 2,
      height: 3
    })
  })

  it('refuses text picks, non-PNG bytes and oversized dimensions', () => {
    expect(() => nativeChatAppshotPayloadFromPick({ kind: 'text', text: 'secret' })).toThrow()
    expect(() =>
      nativeChatAppshotPayloadFromPick({
        kind: 'image',
        png: 'aGVsbG8gd29ybGQ=',
        width: 1,
        height: 1
      })
    ).toThrow()
    expect(() =>
      nativeChatAppshotPayloadFromPick({ kind: 'image', png: PNG, width: 5000, height: 1 })
    ).toThrow()
  })
})
