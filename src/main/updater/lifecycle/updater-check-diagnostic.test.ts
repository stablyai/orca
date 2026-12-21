import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import {
  describeFetchDiagnostic,
  formatUpdaterCheckDetail,
  sanitizeUrlForDiagnostic
} from './updater-check-diagnostic'

describe('updater-check-diagnostic', () => {
  it('strips credentials, query tokens, and hashes while keeping origin and pathname', () => {
    expect(
      sanitizeUrlForDiagnostic(
        'https://user:secret@release-assets.githubusercontent.com/github-production-release-asset/123/Orca.dmg?X-Amz-Signature=abc&token=xyz#frag'
      )
    ).toBe(
      'https://release-assets.githubusercontent.com/github-production-release-asset/123/Orca.dmg'
    )
    expect(sanitizeUrlForDiagnostic('not-a-url://alice:pw@example.com/path?secret=1#h')).toBe(
      'not-a-url://example.com/path'
    )
  })

  it('unwraps fetch failed errors to their root cause', () => {
    const err = new TypeError('fetch failed', {
      cause: new Error('getaddrinfo ENOTFOUND github.com')
    })
    expect(formatUpdaterCheckDetail(err)).toBe('getaddrinfo ENOTFOUND github.com')
  })

  it('preserves HttpError status codes while stripping Headers dumps, HTML, and stack traces', () => {
    const err = Object.assign(
      new Error(
        `Error invoking remote method 'updater:check': Error: Cannot download https://github.com/stablyai/orca/releases.atom?t=secret\n<html><body>502 Bad Gateway</body></html>\nHeaders: {\n  "authorization": "Bearer topsecret"\n}\n    at fetchFile (/app/main.js:10:2)`
      ),
      { statusCode: 502 }
    )
    expect(formatUpdaterCheckDetail(err)).toBe(
      'HTTP 502: Cannot download https://github.com/stablyai/orca/releases.atom'
    )
  })

  it('redacts auth tokens, home directory, ANSI escapes, and control characters', () => {
    const home = homedir()
    const raw = `\u001b[31mBearer abc.def.ghi\u001b[0m Basic dXNlcjpwYXNz\u0007 reading ${home}/cache/update.yml`
    expect(formatUpdaterCheckDetail(raw)).toBe(
      'Bearer <redacted> Basic <redacted> reading <home>/cache/update.yml'
    )
  })

  it('truncates to 240 UTF-16 code units without splitting surrogate pairs', () => {
    const raw = `${'a'.repeat(239)}📁tail`
    const result = formatUpdaterCheckDetail(raw)
    expect(result).toBe('a'.repeat(239))
    expect(result?.length).toBeLessThanOrEqual(240)
  })

  it('returns undefined for empty or generic Unknown error values', () => {
    expect(formatUpdaterCheckDetail('')).toBeUndefined()
    expect(formatUpdaterCheckDetail('   ')).toBeUndefined()
    expect(formatUpdaterCheckDetail(new Error('Unknown error'))).toBeUndefined()
    expect(formatUpdaterCheckDetail(null)).toBeUndefined()
  })

  it('formats fetch diagnostics without duplicating the sanitized URL', () => {
    const url = 'https://github.com/stablyai/orca/releases.atom?retry=1'
    expect(describeFetchDiagnostic(url, undefined, '15s')).toBe(
      'Timeout (15s) fetching https://github.com/stablyai/orca/releases.atom'
    )
    expect(describeFetchDiagnostic(url, new Error('net::ERR_CONNECTION_CLOSED'))).toBe(
      'net::ERR_CONNECTION_CLOSED fetching https://github.com/stablyai/orca/releases.atom'
    )
  })
})
