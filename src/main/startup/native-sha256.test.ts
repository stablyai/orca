import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSha256Digest, sha256 } from '../../shared/hashing/sha256'
import { installNativeSha256Digest, nativeSha256 } from './native-sha256'

const SESSION_IDS = [
  '',
  'chat-live',
  'chat-phone-only',
  'a'.repeat(55),
  'a'.repeat(56),
  'a'.repeat(63),
  'a'.repeat(64),
  'b'.repeat(129),
  'session-日本語-🚀-0123456789abcdef'
]

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

afterEach(() => {
  setSha256Digest(null)
})

describe('native sha256 digest', () => {
  it('matches the pure-JS digest byte-for-byte and produces identical chatPaneKey values', async () => {
    vi.resetModules()
    const jsAddress = await import('../../shared/agent-session/view/chat-pane-address')
    const jsKeys = SESSION_IDS.map((id) => jsAddress.chatPaneKey(id))

    expect(jsKeys[1]).toBe(
      'structured-agent-session-chat-live:45d9de08-db91-4cc8-a715-58515fd803b4'
    )
    expect(jsKeys[2]).toBe(
      'structured-agent-session-chat-phone-only:d9baebe1-b1c3-4537-a968-4a95c98442fb'
    )

    vi.resetModules()
    const nativeInstaller = await import('./native-sha256')
    const nativeHashing = await import('../../shared/hashing/sha256')
    const nativeAddress = await import('../../shared/agent-session/view/chat-pane-address')
    // Replace the default first so a no-op installer cannot silently pass via sha256Js.
    nativeHashing.setSha256Digest(() => new Uint8Array(32))
    nativeInstaller.installNativeSha256Digest()
    try {
      const nativeKeys = SESSION_IDS.map((id) => nativeAddress.chatPaneKey(id))
      expect(nativeKeys).toEqual(jsKeys)
    } finally {
      nativeHashing.setSha256Digest(null)
    }

    // Subarray with non-zero byteOffset and empty input must match standalone Uint8Array output.
    const backing = new Uint8Array([0xff, 0x61, 0x62, 0x63, 0xfe])
    const slice = backing.subarray(1, 4)
    const jsEmpty = sha256(new Uint8Array(0))
    const jsSlice = sha256(slice)
    installNativeSha256Digest()
    const nativeEmpty = sha256(new Uint8Array(0))
    const nativeSlice = sha256(slice)

    expect(hex(nativeEmpty)).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
    expect(nativeEmpty).toEqual(jsEmpty)
    expect(nativeSlice).toEqual(jsSlice)
    expect(nativeSlice.byteOffset).toBe(0)
    expect(nativeSlice.buffer.byteLength).toBe(32)
    expect(nativeSha256(slice)).toEqual(jsSlice)
  })
})
