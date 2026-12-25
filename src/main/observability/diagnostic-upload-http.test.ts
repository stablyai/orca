import { afterEach, describe, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import { MAX_RESPONSE_BYTES, postJsonForJson } from './diagnostic-upload-http'

describe('diagnostic-upload-http', () => {
  afterEach(() => {
    setMainHttpClient(null)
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
