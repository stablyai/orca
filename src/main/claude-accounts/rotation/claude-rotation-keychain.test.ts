import { describe, expect, it } from 'vitest'
import { encodeKeychainSlot, parseKeychainSlot } from './claude-rotation-keychain'

describe('encodeKeychainSlot', () => {
  it('writes non-ASCII characters as escapes so the slot reads back as JSON', () => {
    const slot = {
      claudeAiOauth: { accessToken: 'token', refreshToken: 'refresh' },
      mcpOAuth: { '사내 서버|1': { serverName: '사내 서버 😀' } }
    }
    const text = encodeKeychainSlot(slot)
    expect(text).toMatch(/^[\x20-\x7e]*$/)
    expect(JSON.parse(text)).toEqual(slot)
    expect(parseKeychainSlot(text)).toEqual(slot)
  })
})

describe('parseKeychainSlot', () => {
  it('reads a slot security printed as hex', () => {
    const raw = Buffer.from(JSON.stringify({ name: '한글' }), 'utf8').toString('hex')
    expect(parseKeychainSlot(raw)).toEqual({ name: '한글' })
  })
})
