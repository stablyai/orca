import { describe, expect, it } from 'vitest'
import { WEIXIN_CDN_BASE, decodeWeixinAesKey, weixinCdnDownloadUrl } from './weixin-cdn'

const KEY = Buffer.from('00112233445566778899aabbccddeeff', 'hex')

describe('weixinCdnDownloadUrl', () => {
  it('keeps a trusted full URL and rebuilds its origin, dropping userinfo and odd ports', () => {
    const kept = weixinCdnDownloadUrl({
      full_url: 'https://novac2c.cdn.weixin.qq.com/c2c/full-download?encrypted_query_param=a%20b'
    })
    expect(kept).toBe(
      'https://novac2c.cdn.weixin.qq.com/c2c/full-download?encrypted_query_param=a%20b'
    )
    const parsed = new URL(kept!)
    expect(parsed.username).toBe('')
    expect(parsed.password).toBe('')
    expect(parsed.port).toBe('')
    expect(parsed.protocol).toBe('https:')
  })

  it.each([
    ['userinfo', 'https://someone:secret@novac2c.cdn.weixin.qq.com/c2c/x?p=1'],
    ['a non-443 port', 'https://novac2c.cdn.weixin.qq.com:8443/c2c/x?p=1'],
    ['plain http', 'http://novac2c.cdn.weixin.qq.com/c2c/x?p=1'],
    ['another host', 'https://example.test/c2c/x?p=1'],
    ['another scheme', 'file:///etc/passwd']
  ])('refuses a full URL with %s, and builds one from the base instead', (_why, full_url) => {
    expect(weixinCdnDownloadUrl({ full_url })).toBeNull()
    expect(weixinCdnDownloadUrl({ full_url, encrypt_query_param: 'p 1&2' })).toBe(
      `${WEIXIN_CDN_BASE}/download?encrypted_query_param=p+1%262`
    )
  })

  it('refuses a CDN base that is not an official host, and a message with nothing to build from', () => {
    expect(
      weixinCdnDownloadUrl({ encrypt_query_param: 'p' }, { cdnBaseUrl: 'https://example.test/c2c' })
    ).toBeNull()
    expect(
      weixinCdnDownloadUrl(
        { encrypt_query_param: 'p' },
        { cdnBaseUrl: 'https://user:pass@novac2c.cdn.weixin.qq.com/c2c' }
      )
    ).toBeNull()
    expect(weixinCdnDownloadUrl({})).toBeNull()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a number where the wire says string is the case under test
    expect(weixinCdnDownloadUrl({ encrypt_query_param: 123 as unknown as string })).toBeNull()
    expect(weixinCdnDownloadUrl({ encrypt_query_param: '   ' })).toBeNull()
  })

  it('accepts a loopback base only when the test seam allows it', () => {
    const base = 'http://127.0.0.1:4321/c2c'
    expect(weixinCdnDownloadUrl({ encrypt_query_param: 'p' }, { cdnBaseUrl: base })).toBeNull()
    expect(
      weixinCdnDownloadUrl({ encrypt_query_param: 'p' }, { cdnBaseUrl: base, allowLoopback: true })
    ).toBe('http://127.0.0.1:4321/c2c/download?encrypted_query_param=p')
  })
})

describe('decodeWeixinAesKey', () => {
  it('reads a bare hex key, base64 of its 16 bytes, and base64 of its 32 hex characters', () => {
    const hex = KEY.toString('hex')
    expect(decodeWeixinAesKey(hex)?.equals(KEY)).toBe(true)
    expect(decodeWeixinAesKey(KEY.toString('base64'))?.equals(KEY)).toBe(true)
    expect(decodeWeixinAesKey(Buffer.from(hex, 'ascii').toString('base64'))?.equals(KEY)).toBe(true)
    expect(decodeWeixinAesKey(`  ${hex}  `)?.equals(KEY)).toBe(true)
  })

  it('returns null for a value that is not a key at all', () => {
    expect(decodeWeixinAesKey(undefined)).toBeNull()
    expect(decodeWeixinAesKey(123)).toBeNull()
    expect(decodeWeixinAesKey({ key: 'x' })).toBeNull()
    expect(decodeWeixinAesKey('')).toBeNull()
    expect(decodeWeixinAesKey('not-a-key')).toBeNull()
    expect(decodeWeixinAesKey(Buffer.alloc(20, 1).toString('base64'))).toBeNull()
  })
})
