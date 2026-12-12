import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient, type MainHttpClient } from '../network/http-client'
import { deleteBundle, uploadBundle } from './diagnostic-bundle-upload'
import { MAX_RESPONSE_BYTES, postJsonForJson } from './diagnostic-upload-http'

describe('diagnostic-upload-http', () => {
  afterEach(() => {
    setMainHttpClient(null)
  })

  it('routes token, upload, and delete requests through the main proxy-aware HTTP client', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    const customClient: MainHttpClient = {
      proxySession: () => null,
      fetch: async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        if (url === 'https://diagnostics.example.test/diagnostics/token') {
          return new Response(
            JSON.stringify({
              token: 'tok-123',
              expires_at: '2026-12-12T12:00:00Z',
              upload_url: 'https://diagnostics.example.test/diagnostics/upload',
              max_bytes: 4096
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (url === 'https://diagnostics.example.test/diagnostics/upload') {
          return new Response(JSON.stringify({ ticket_id: 'ticket_1234567890abcdef' }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          })
        }
        if (url === 'https://diagnostics.example.test/diagnostics/delete/ticket_1234567890abcdef') {
          return new Response(null, { status: 204 })
        }
        return new Response('unexpected', { status: 404 })
      }
    }
    setMainHttpClient(customClient)

    const result = await uploadBundle({
      tokenEndpoint: 'https://diagnostics.example.test/diagnostics/token',
      payload: '{"span":"ok"}\n',
      bundleSubmissionId: 'submission_1234567890'
    })
    expect(result).toEqual({ ticketId: 'ticket_1234567890abcdef' })

    await deleteBundle({
      tokenEndpoint: 'https://diagnostics.example.test/diagnostics/token',
      ticketId: 'ticket_1234567890abcdef'
    })

    expect(calls).toHaveLength(3)
    for (const call of calls) {
      expect(call.init?.method).toBe('POST')
      expect(call.init?.redirect).toBe('error')
      const headers = new Headers(call.init?.headers)
      expect(headers.get('accept')).toBe('application/json')
      expect(headers.has('content-length')).toBe(false)
    }

    const uploadHeaders = new Headers(calls[1]!.init?.headers)
    expect(uploadHeaders.get('authorization')).toBe('Bearer tok-123')
    expect(uploadHeaders.get('content-type')).toBe('application/x-ndjson')
    expect(calls[1]!.init?.body).toBe('{"span":"ok"}\n')
  })

  it('enforces MAX_RESPONSE_BYTES and cancels oversized streaming responses', async () => {
    let streamCanceled = false
    let emitted = 0
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              emitted += 1
              controller.enqueue(new Uint8Array(emitted === 1 ? MAX_RESPONSE_BYTES : 1))
            },
            cancel() {
              streamCanceled = true
            }
          }),
          { status: 200 }
        )
    })

    await expect(
      postJsonForJson('https://diagnostics.example.test/token', { a: 1 }, 5_000)
    ).rejects.toThrow('diagnostic response exceeded size limit')
    expect(streamCanceled).toBe(true)
  })

  it('times out stalled requests with a sanitized timeout error', async () => {
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (_url, init) => {
        await new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true
          })
        })
        return new Response('{}')
      }
    })

    await expect(postJsonForJson('https://diagnostics.example.test/token', {}, 30)).rejects.toThrow(
      'diagnostic network request timed out'
    )
  })

  it('preserves URL validation, HTTP status, empty body, malformed JSON, and sanitized network errors', async () => {
    await expect(postJsonForJson('not a url', {}, 5_000)).rejects.toThrow(
      'diagnostic endpoint configuration is invalid'
    )
    await expect(postJsonForJson('file:///etc/passwd', {}, 5_000)).rejects.toThrow(
      'diagnostic endpoint must use http(s)'
    )

    let errorBodyCanceled = false
    setMainHttpClient({
      proxySession: () => null,
      fetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            cancel() {
              errorBodyCanceled = true
            }
          }),
          { status: 503 }
        )
    })
    await expect(
      postJsonForJson('https://diagnostics.example.test/token', {}, 5_000)
    ).rejects.toThrow('HTTP 503')
    expect(errorBodyCanceled).toBe(true)

    setMainHttpClient({
      proxySession: () => null,
      fetch: async () => new Response('', { status: 200 })
    })
    await expect(
      postJsonForJson('https://diagnostics.example.test/token', {}, 5_000)
    ).resolves.toEqual({})

    setMainHttpClient({
      proxySession: () => null,
      fetch: async () => new Response('not-json', { status: 200 })
    })
    await expect(
      postJsonForJson('https://diagnostics.example.test/token', {}, 5_000)
    ).rejects.toThrow('malformed JSON response (HTTP 200)')

    setMainHttpClient({
      proxySession: () => null,
      fetch: async () => {
        throw new Error('getaddrinfo ENOTFOUND internal-support-host.private')
      }
    })
    await expect(
      postJsonForJson('https://diagnostics.example.test/token', {}, 5_000)
    ).rejects.toThrow(/^diagnostic network request failed$/)
  })
})
