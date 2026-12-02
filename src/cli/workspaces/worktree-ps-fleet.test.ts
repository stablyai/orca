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

    expect(performance.now() - startedAt).toBeLessThan(3_000)
    expect(result.result.hostScope?.omittedHostIds).toEqual([hostId])
  } finally {
    for (const socket of server.clients) {
      socket.terminate()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
