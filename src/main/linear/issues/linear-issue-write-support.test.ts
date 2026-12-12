import { createServer } from 'node:http'
import { afterEach, expect, it } from 'vitest'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'
import { LinearClient } from '../requests/linear-sdk'
import { ResponseUnreadableLinearError } from '../requests/linear-graphql-errors'
import {
  LinearWriteFailure,
  classifyLinearWriteFailure,
  runLinearWrite
} from './linear-issue-write-support'

const servers: (() => Promise<void>)[] = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!()
  }
})

function serveResponse(status: number, body: string, destroyMidBody = false): Promise<string> {
  const server = createServer((request, response) => {
    request.resume()
    response.writeHead(status, { 'content-type': 'application/json' })
    if (destroyMidBody) {
      response.write(body)
      setTimeout(() => response.destroy(), 10)
    } else {
      response.end(body)
    }
  })
  return new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Missing loopback address')
      }
      servers.push(
        () =>
          new Promise<void>((done, reject) => {
            server.closeAllConnections?.()
            server.close((error) => (error ? reject(error) : done()))
          })
      )
      resolve(`http://127.0.0.1:${address.port}/graphql`)
    })
  })
}

function workspaceEntry(apiUrl: string): LinearClientForWorkspace {
  const client = new LinearClient({ apiUrl, apiKey: 'test-key' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runLinearWrite only reaches client when no signal is given.
  return {
    workspace: { id: 'workspace-1' },
    client,
    credential: {}
  } as unknown as LinearClientForWorkspace
}

const CREATE_COMMENT = `
  mutation CreateComment($input: CommentCreateInput!) {
    commentCreate(input: $input) { success comment { id } }
  }
`

it('classifies an unreadable 2xx response as unconfirmed instead of failed', () => {
  const error = new ResponseUnreadableLinearError('Linear API response parse failed: terminated', {
    status: 200,
    cause: new Error('terminated')
  })

  expect(classifyLinearWriteFailure(error).kind).toBe('unconfirmed')
})

it('keeps the existing keyword table for errors that are not unreadable responses', () => {
  expect(classifyLinearWriteFailure(new Error('boom')).kind).toBe('failed')
  expect(classifyLinearWriteFailure(new Error('duplicate id')).kind).toBe('duplicate_id')
  const writeFailure = new LinearWriteFailure('unconfirmed', 'already classified')
  expect(classifyLinearWriteFailure(writeFailure)).toBe(writeFailure)
})

it('reports a write whose 2xx body was truncated as unconfirmed', async () => {
  const apiUrl = await serveResponse(200, '{"data":{"commentCreate":{"success":true')
  const entry = workspaceEntry(apiUrl)

  const error = await runLinearWrite(entry, undefined, (client) =>
    client.client.rawRequest(CREATE_COMMENT, { input: { issueId: 'issue-1', body: 'hi' } })
  ).catch((caught: unknown) => caught)

  expect(error).toBeInstanceOf(LinearWriteFailure)
  expect(error).toMatchObject({
    kind: 'unconfirmed',
    message: expect.stringContaining('Linear API response parse failed:')
  })
})

it('reports a write whose 2xx body stopped mid-stream as unconfirmed', async () => {
  const apiUrl = await serveResponse(200, '{"data":{"commentCreate":{"success":true', true)
  const entry = workspaceEntry(apiUrl)

  const error = await runLinearWrite(entry, undefined, (client) =>
    client.client.rawRequest(CREATE_COMMENT, { input: { issueId: 'issue-1', body: 'hi' } })
  ).catch((caught: unknown) => caught)

  expect(error).toBeInstanceOf(LinearWriteFailure)
  expect(error).toMatchObject({ kind: 'unconfirmed' })
})

it('keeps a readable 4xx write rejection classified as failed', async () => {
  const apiUrl = await serveResponse(400, '{"errors":[{"message":"Input is invalid"}]}')
  const entry = workspaceEntry(apiUrl)

  const error = await runLinearWrite(entry, undefined, (client) =>
    client.client.rawRequest(CREATE_COMMENT, { input: { issueId: 'issue-1', body: 'hi' } })
  ).catch((caught: unknown) => caught)

  expect(error).toBeInstanceOf(LinearWriteFailure)
  expect(error).toMatchObject({ kind: 'failed' })
})
