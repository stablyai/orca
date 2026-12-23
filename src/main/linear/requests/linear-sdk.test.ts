import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { toLinearAccessError } from '../issues/context/linear-access-errors'
import { classifyLinearWriteFailure } from '../issues/linear-issue-write-support'
import { createLinearClient } from './linear-sdk'
import { linearTransportErrorCodes } from './linear-request-recovery'
import { ResponseUnreadableLinearError } from './linear-graphql-errors'

afterEach(() => {
  setMainHttpClient(null)
})

// Electron's net.fetch rejects this way: a bare net::ERR_* message and no code.
function resetOnceThenAnswer(data: unknown): { attempts: () => number } {
  let attempts = 0
  setMainHttpClient({
    fetch: async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('net::ERR_CONNECTION_RESET')
      }
      return Response.json({ data })
    },
    proxySession: () => null
  })
  return { attempts: () => attempts }
}

const client = () =>
  createLinearClient({ apiUrl: 'http://127.0.0.1:9/graphql', apiKey: 'lin_api_key' })

it('retries a query that Chromium reset mid-flight', async () => {
  const transport = resetOnceThenAnswer({ viewer: { id: 'viewer-1' } })

  const data = await client().client.request<{ viewer: { id: string } }>('query { viewer { id } }')

  expect(data.viewer.id).toBe('viewer-1')
  expect(transport.attempts()).toBe(2)
})

it('reports a write that Chromium reset as unconfirmed without resending it', async () => {
  const transport = resetOnceThenAnswer({ commentCreate: { success: true } })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(transport.attempts()).toBe(1)
  expect(classifyLinearWriteFailure(error).kind).toBe('unconfirmed')
  expect(linearTransportErrorCodes(error)).toEqual(['net::ERR_CONNECTION_RESET'])
})

it('reports the exhausted window when Linear rejects a mutation before execution', async () => {
  setMainHttpClient({
    fetch: async () =>
      Response.json(
        { errors: [{ message: 'Quota exhausted', extensions: { code: 'RATELIMITED' } }] },
        {
          status: 400,
          headers: {
            'X-RateLimit-Requests-Remaining': '12',
            'X-RateLimit-Requests-Reset': '1792160900000',
            'X-RateLimit-Complexity-Remaining': '0',
            'X-RateLimit-Complexity-Reset': '1792160400001',
            'Retry-After': '15'
          }
        }
      ),
    proxySession: () => null
  })
  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(classifyLinearWriteFailure(error).kind).toBe('rate_limited')
  expect(toLinearAccessError(error)).toMatchObject({
    code: 'linear_rate_limited',
    data: { resetAt: 1792160401, retryAfter: 15 }
  })
})

it('classifies a 2xx write whose body cannot be parsed as unconfirmed', async () => {
  setMainHttpClient({
    fetch: async () => new Response('{"data":{"commentCreate":{"success":true', { status: 200 }),
    proxySession: () => null
  })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(error).toBeInstanceOf(ResponseUnreadableLinearError)
  expect(error).toMatchObject({
    message: expect.stringContaining('Linear API response parse failed:')
  })
  expect(classifyLinearWriteFailure(error).kind).toBe('unconfirmed')
})

it('classifies a 2xx write whose body stream fails as unconfirmed', async () => {
  setMainHttpClient({
    fetch: async () =>
      new Response(unreadableBodyStream(new Error('net::ERR_EMPTY_RESPONSE')), { status: 200 }),
    proxySession: () => null
  })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(error).toBeInstanceOf(ResponseUnreadableLinearError)
  expect(classifyLinearWriteFailure(error).kind).toBe('unconfirmed')
})

it('leaves a readable 4xx write failure classified as failed', async () => {
  setMainHttpClient({
    fetch: async () =>
      Response.json({ errors: [{ message: 'Input is invalid' }] }, { status: 400 }),
    proxySession: () => null
  })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(classifyLinearWriteFailure(error).kind).toBe('failed')
})

function unreadableBodyStream(error: Error): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"data":'))
      controller.error(error)
    }
  })
}
