import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { classifyLinearWriteFailure } from '../issues/linear-issue-write-support'
import { createLinearClient } from './linear-sdk'
import { linearTransportErrorCodes } from './linear-request-recovery'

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

it('reports a write whose 2xx response body cannot be read as unconfirmed', async () => {
  let attempts = 0
  setMainHttpClient({
    fetch: async () => {
      attempts += 1
      return new Response('{"data":', { status: 200 })
    },
    proxySession: () => null
  })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(attempts).toBe(1)
  expect(classifyLinearWriteFailure(error).kind).toBe('unconfirmed')
})

it('keeps a write failed when a non-2xx response body cannot be read', async () => {
  setMainHttpClient({
    fetch: async () => new Response('<html>', { status: 500 }),
    proxySession: () => null
  })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(classifyLinearWriteFailure(error).kind).toBe('failed')
})
