import { randomBytes } from 'node:crypto'
import { WebSocketServer } from 'ws'
import { expect, it } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { sendRemoteRuntimeRequestOnSocket } from '../../shared/remote-runtime/requests/remote-runtime-request-socket'
import {
  readWorktreePsAcrossServers,
  WORKTREE_PS_PAIRED_READ_TIMEOUT_MS
} from './worktree-ps-fleet'

it('returns the local listing and tears down a paired server that never answers', async () => {
  const hostId = 'runtime:00000000-0000-4000-8000-000000000000'
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  server.on('connection', () => {})
  await new Promise<void>((resolve) => server.once('listening', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected TCP listener')
  }

  try {
    const client = {
      call: async () => ({
        result: {
          worktrees: [],
          totalCount: 0,
          truncated: false,
          hostScope: { hostIds: ['local'], omittedHostIds: [hostId] }
        }
      })
    } as unknown as RuntimeClient
    const startedAt = performance.now()
    const result = await readWorktreePsAcrossServers(client, {}, async () => {
      const response = await sendRemoteRuntimeRequestOnSocket(
        {
          endpoint: `ws://127.0.0.1:${address.port}`,
          hostPublicKeyB64: randomBytes(32).toString('base64'),
          credential: { kind: 'token', deviceToken: 'test' }
        },
        'worktree.ps',
        {},
        WORKTREE_PS_PAIRED_READ_TIMEOUT_MS
      ).catch(() => null)
      return response?.ok ? response.result : null
    })

    expect(performance.now() - startedAt).toBeLessThan(1_000)
    expect(result.result.hostScope?.omittedHostIds).toEqual([hostId])
  } finally {
    for (const socket of server.clients) {
      socket.terminate()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('aborts a stalled listing read before it can request another part', async () => {
  const hostId = 'runtime:00000000-0000-4000-8000-000000000001'
  let parts = 0
  let closed = false
  const client = {
    call: async () => ({
      result: {
        worktrees: [],
        totalCount: 0,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [hostId] }
      }
    })
  } as unknown as RuntimeClient
  await readWorktreePsAcrossServers(client, {}, async (_host, _params, signal) => {
    while (!signal?.aborted) {
      parts++
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    closed = true
    return null
  })
  const atResult = parts
  await new Promise((resolve) => setTimeout(resolve, 100))
  expect(parts).toBe(atResult)
  expect(closed).toBe(true)
})

it('keeps an explicit paired selector read unbounded', async () => {
  const hostId = 'runtime:00000000-0000-4000-8000-000000000002'
  const client = {
    call: async () => ({
      result: {
        worktrees: [],
        totalCount: 0,
        truncated: false,
        hostScope: { hostIds: ['local'], omittedHostIds: [hostId] }
      }
    })
  } as unknown as RuntimeClient
  const result = await readWorktreePsAcrossServers(
    client,
    {},
    async () => {
      await new Promise((resolve) => setTimeout(resolve, WORKTREE_PS_PAIRED_READ_TIMEOUT_MS + 50))
      return { worktrees: [], totalCount: 0, truncated: false }
    },
    false
  )
  expect(result.result.hostScope?.omittedHostIds).toEqual([])
})
