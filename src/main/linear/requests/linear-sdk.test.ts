import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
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

it('reports a write that Chromium reset as unconfirmed without resending it', async () => {
  const transport = resetOnceThenAnswer({ commentCreate: { success: true } })

  const error = await client()
    .createComment({ issueId: 'issue-1', body: 'hi' })
    .catch((caught: unknown) => caught)

  expect(transport.attempts()).toBe(1)
  expect(classifyLinearWriteFailure(error).kind).toBe('unconfirmed')
  expect(linearTransportErrorCodes(error)).toEqual(['net::ERR_CONNECTION_RESET'])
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

it('throws instead of looping forever when Linear returns a stalled cursor', async () => {
  let calls = 0
  setMainHttpClient({
    fetch: async () => {
      calls += 1
      return Response.json({
        data: {
          teams: {
            nodes: [{ id: 't1', name: 'Eng', key: 'ENG' }],
            pageInfo: { hasNextPage: true, endCursor: 'cursor-1' }
          }
        }
      })
    },
    proxySession: () => null
  })

  const page = await client().teams({ first: 1 })
  expect(page.pageInfo.hasNextPage).toBe(true)
  await expect(page.fetchNext()).rejects.toThrow(/pagination stalled/i)
  expect(page.nodes).toHaveLength(1)
  expect(calls).toBe(2)
})
