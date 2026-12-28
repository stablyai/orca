import { describe, expect, it } from 'vitest'
import {
  checkFilePageCorsResponseHeaders,
  sanitizeFilePageCorsRequestHeaders
} from './browser-session-file-page-cors'

describe('browser-session-file-page-cors', () => {
  it('strips ambient cookies and sets Origin: null on file:// cross-origin fetches', () => {
    const sanitized = sanitizeFilePageCorsRequestHeaders(
      { url: 'https://api.example.com/me', resourceType: 'xhr', initiatorOrigin: 'file://' },
      { Cookie: 'session=secret', Origin: 'file://', Accept: 'application/json' }
    )
    expect(sanitized).toEqual({ Accept: 'application/json', Origin: 'null' })

    expect(
      sanitizeFilePageCorsRequestHeaders(
        { url: 'wss://api.example.com/ws', resourceType: 'webSocket', initiatorOrigin: 'file://' },
        { Cookie: 'session=secret', Origin: 'file://' }
      )
    ).toEqual({ Origin: 'null' })
    expect(
      sanitizeFilePageCorsRequestHeaders(
        { url: 'https://api.example.com/beacon', resourceType: 'ping', initiatorOrigin: 'file://' },
        { Cookie: 'session=secret', Origin: 'file://' }
      )
    ).toEqual({ Origin: 'null' })

    const webHeaders = { Cookie: 'session=ok', Origin: 'https://app.example.com' }
    expect(
      sanitizeFilePageCorsRequestHeaders(
        {
          url: 'https://api.example.com/me',
          resourceType: 'xhr',
          initiatorOrigin: 'https://app.example.com'
        },
        webHeaders
      )
    ).toBe(webHeaders)
  })

  it('allows file:// cross-origin responses only with Access-Control-Allow-Origin * or null', () => {
    const base = {
      url: 'http://localhost:3000/api',
      resourceType: 'xhr',
      initiatorOrigin: 'file://'
    }
    expect(checkFilePageCorsResponseHeaders({ ...base, responseHeaders: {} })).toEqual({
      cancel: true
    })
    expect(
      checkFilePageCorsResponseHeaders({
        ...base,
        responseHeaders: { 'Access-Control-Allow-Origin': ['https://other.example'] }
      })
    ).toEqual({ cancel: true })
    expect(
      checkFilePageCorsResponseHeaders({
        ...base,
        responseHeaders: { 'access-control-allow-origin': ['*'] }
      })
    ).toBeNull()
    expect(
      checkFilePageCorsResponseHeaders({
        ...base,
        responseHeaders: { 'Access-Control-Allow-Origin': ['null'] }
      })
    ).toBeNull()
    expect(
      checkFilePageCorsResponseHeaders({
        url: 'http://localhost:3000/api',
        resourceType: 'xhr',
        initiatorOrigin: 'https://app.example.com',
        responseHeaders: {}
      })
    ).toBeNull()
  })
})
