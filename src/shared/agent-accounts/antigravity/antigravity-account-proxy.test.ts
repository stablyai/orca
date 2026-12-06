import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_BYPASS_FAILURE_COPY,
  ANTIGRAVITY_PROXY_BYPASS_MAX_LENGTH,
  ANTIGRAVITY_PROXY_FAILURE_COPY,
  ANTIGRAVITY_PROXY_URL_MAX_LENGTH,
  normalizeAntigravityProxyBypassRules,
  normalizeAntigravityProxyUrl,
  redactAntigravityProxyUrl,
  scrubProxyCredentialsFromText
} from './antigravity-account-proxy'

describe('antigravity-account-proxy', () => {
  describe('normalizeAntigravityProxyUrl', () => {
    it('clears proxy on null, undefined, or whitespace-only strings', () => {
      for (const value of [null, undefined, '', '   ', '\t\n']) {
        expect(normalizeAntigravityProxyUrl(value)).toEqual({
          ok: true,
          value: '',
          hasCredentials: false
        })
      }
    })

    it('accepts Go-compatible schemes with host, port, IPv6, and optional credentials', () => {
      expect(normalizeAntigravityProxyUrl('http://proxy.example.com:8080')).toEqual({
        ok: true,
        value: 'http://proxy.example.com:8080',
        hasCredentials: false
      })
      expect(normalizeAntigravityProxyUrl('https://user:s3cr%40t@1.2.3.4:8443/')).toEqual({
        ok: true,
        value: 'https://user:s3cr%40t@1.2.3.4:8443',
        hasCredentials: true
      })
      expect(normalizeAntigravityProxyUrl('socks5://[::1]:1080')).toEqual({
        ok: true,
        value: 'socks5://[::1]:1080',
        hasCredentials: false
      })
      expect(normalizeAntigravityProxyUrl('socks5h://alice@proxy.internal:1080')).toEqual({
        ok: true,
        value: 'socks5h://alice@proxy.internal:1080',
        hasCredentials: true
      })
    })

    it('rejects unsupported schemes, paths/queries/fragments, control chars, and oversized URLs', () => {
      for (const badScheme of [
        'socks://1.2.3.4:1080',
        'socks4://1.2.3.4:1080',
        'socks4a://1.2.3.4:1080',
        'pac://1.2.3.4/proxy.pac',
        'file:///etc/passwd',
        'ftp://1.2.3.4:21'
      ]) {
        expect(normalizeAntigravityProxyUrl(badScheme)).toEqual({
          ok: false,
          value: '',
          code: 'unsupportedProtocol',
          message: ANTIGRAVITY_PROXY_FAILURE_COPY.unsupportedProtocol
        })
      }

      for (const badComponent of [
        'http://1.2.3.4:8080/path',
        'http://1.2.3.4:8080/?a=1',
        'http://1.2.3.4:8080/#frag'
      ]) {
        expect(normalizeAntigravityProxyUrl(badComponent)).toEqual({
          ok: false,
          value: '',
          code: 'invalidComponents',
          message: ANTIGRAVITY_PROXY_FAILURE_COPY.invalidComponents
        })
      }

      expect(normalizeAntigravityProxyUrl('http://1.2.3.4:8080\nfoo')).toEqual({
        ok: false,
        value: '',
        code: 'controlCharacters',
        message: ANTIGRAVITY_PROXY_FAILURE_COPY.controlCharacters
      })
      expect(normalizeAntigravityProxyUrl('http://1.2.3.4: 8080')).toEqual({
        ok: false,
        value: '',
        code: 'controlCharacters',
        message: ANTIGRAVITY_PROXY_FAILURE_COPY.controlCharacters
      })
      expect(
        normalizeAntigravityProxyUrl(
          `http://${'a'.repeat(ANTIGRAVITY_PROXY_URL_MAX_LENGTH)}.example.com:8080`
        )
      ).toEqual({
        ok: false,
        value: '',
        code: 'tooLong',
        message: ANTIGRAVITY_PROXY_FAILURE_COPY.tooLong
      })
      expect(normalizeAntigravityProxyUrl('not a url')).toEqual({
        ok: false,
        value: '',
        code: 'controlCharacters',
        message: ANTIGRAVITY_PROXY_FAILURE_COPY.controlCharacters
      })
      expect(normalizeAntigravityProxyUrl('not-a-url')).toEqual({
        ok: false,
        value: '',
        code: 'invalid',
        message: ANTIGRAVITY_PROXY_FAILURE_COPY.invalid
      })
    })
  })

  describe('normalizeAntigravityProxyBypassRules', () => {
    it('deduplicates and normalizes separated rules while forbidding wildcard *', () => {
      expect(
        normalizeAntigravityProxyBypassRules(' .corp.local ; 10.0.0.0/8, .corp.local\n192.168.1.1 ')
      ).toEqual({
        ok: true,
        value: '.corp.local;10.0.0.0/8;192.168.1.1',
        rules: ['.corp.local', '10.0.0.0/8', '192.168.1.1']
      })

      expect(normalizeAntigravityProxyBypassRules('localhost, *, .internal')).toEqual({
        ok: false,
        value: '',
        code: 'wildcardForbidden',
        message: ANTIGRAVITY_BYPASS_FAILURE_COPY.wildcardForbidden
      })

      expect(normalizeAntigravityProxyBypassRules('a\u0000b')).toEqual({
        ok: false,
        value: '',
        code: 'controlCharacters',
        message: ANTIGRAVITY_BYPASS_FAILURE_COPY.controlCharacters
      })

      expect(
        normalizeAntigravityProxyBypassRules('a'.repeat(ANTIGRAVITY_PROXY_BYPASS_MAX_LENGTH + 1))
      ).toEqual({
        ok: false,
        value: '',
        code: 'tooLong',
        message: ANTIGRAVITY_BYPASS_FAILURE_COPY.tooLong
      })
    })
  })

  describe('credential redaction and diagnostic scrubbing', () => {
    it('never leaks plaintext usernames or passwords across valid or malformed inputs', () => {
      const secretUser = 'acct_secret_user'
      const secretPass = 'p%40ssw0rd_999'

      for (const sample of [
        `socks5h://${secretUser}:${secretPass}@1.2.3.4:1080`,
        `https://${secretUser}:${secretPass}@[2001:db8::1]:8443`,
        `http://${secretUser}@proxy.example.com:8080`,
        `not-valid://${secretUser}:${secretPass}@broken`
      ]) {
        const redacted = redactAntigravityProxyUrl(sample)
        expect(redacted).not.toContain(secretUser)
        expect(redacted).not.toContain(secretPass)
      }

      expect(redactAntigravityProxyUrl(`socks5h://${secretUser}:${secretPass}@1.2.3.4:1080`)).toBe(
        'socks5h://***:***@1.2.3.4:1080'
      )
      expect(redactAntigravityProxyUrl(`http://${secretUser}@1.2.3.4:8080`)).toBe(
        'http://***@1.2.3.4:8080'
      )
      expect(redactAntigravityProxyUrl('http://1.2.3.4:8080')).toBe('http://1.2.3.4:8080')
      expect(redactAntigravityProxyUrl('socks4://user:pass@1.2.3.4:1080')).toBe('[invalid proxy]')

      const diag = `dial tcp: proxyconnect tcp: socks5h://${secretUser}:${secretPass}@1.2.3.4:1080: connection refused`
      const scrubbed = scrubProxyCredentialsFromText(diag)
      expect(scrubbed).not.toContain(secretUser)
      expect(scrubbed).not.toContain(secretPass)
      expect(scrubbed).toContain('socks5h://***:***@1.2.3.4:1080')
    })
  })
})
