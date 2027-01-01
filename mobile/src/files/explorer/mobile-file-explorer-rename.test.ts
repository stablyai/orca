import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import {
  FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY,
  FILE_RENAME_OPERATION_ID_RUNTIME_CAPABILITY
} from '#shared/file-access/files-runtime-capabilities'
import { runHostMutation } from '../../query/host-mutation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { explorerRename } from './mobile-file-explorer-mutations'

function createClient(handler: (method: string, params: unknown) => Promise<unknown>): RpcClient {
  return {
    getState: () => 'connected',
    getLastConnectedAt: () => Date.now(),
    onStateChange: () => () => {},
    sendRequest: vi.fn(async (method: string, params?: unknown) => ({
      id: '1',
      ok: true,
      result: await handler(method, params)
    }))
  } as unknown as RpcClient
}

function makeContext(client: RpcClient) {
  return {
    hostId: 'host-1',
    queryClient: new QueryClient(),
    client: () => client,
    connected: () => Promise.resolve()
  }
}

const target = { exec: 'local', worktree: 'wt-1' } as const

describe('explorerRename lost-reply recovery', () => {
  it('replays files.rename with the same operationId on capable hosts without calling pathsExist', async () => {
    const renameCalls: { operationId?: string }[] = []
    const methods: string[] = []
    let failFirst = true
    const client = createClient(async (method, params) => {
      methods.push(method)
      if (method === 'status.get') {
        return {
          capabilities: [
            FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY,
            FILE_RENAME_OPERATION_ID_RUNTIME_CAPABILITY
          ]
        }
      }
      if (method === 'worktree.show') {
        return { worktree: { hostId: 'local' } }
      }
      if (method === 'files.rename') {
        renameCalls.push(params as { operationId?: string })
        if (failFirst) {
          failFirst = false
          throw markRpcDeliveryUnknown(new Error('RPC response timed out after send'))
        }
        return { ok: true }
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    await runHostMutation(explorerRename, makeContext(client), {
      target,
      from: 'a.txt',
      to: 'b.txt'
    })

    expect(methods).not.toContain('files.pathsExist')
    expect(renameCalls).toHaveLength(2)
    expect(renameCalls[0]!.operationId).toBeTruthy()
    expect(renameCalls[1]!.operationId).toBe(renameCalls[0]!.operationId)

    // A separate rename attempt gets a fresh operationId.
    await runHostMutation(explorerRename, makeContext(client), {
      target,
      from: 'c.txt',
      to: 'd.txt'
    })
    expect(renameCalls[2]!.operationId).not.toBe(renameCalls[0]!.operationId)
  })

  it('does not resend files.rename on older hosts when from exists or to is missing', async () => {
    let renameCount = 0
    const client = createClient(async (method) => {
      if (method === 'status.get') {
        return { capabilities: [FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY] }
      }
      if (method === 'worktree.show') {
        return { worktree: { hostId: 'local' } }
      }
      if (method === 'files.rename') {
        renameCount += 1
        throw markRpcDeliveryUnknown(new Error('RPC response timed out after send'))
      }
      if (method === 'files.pathsExist') {
        return [{ exists: true }, { exists: false }]
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    await expect(
      runHostMutation(explorerRename, makeContext(client), {
        target,
        from: 'a.txt',
        to: 'b.txt'
      })
    ).rejects.toThrow("Couldn't confirm the rename")
    expect(renameCount).toBe(1)
  })

  it('confirms on older hosts when from is gone and to exists', async () => {
    let renameCount = 0
    const client = createClient(async (method) => {
      if (method === 'status.get') {
        return { capabilities: [FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY] }
      }
      if (method === 'worktree.show') {
        return { worktree: { hostId: 'local' } }
      }
      if (method === 'files.rename') {
        renameCount += 1
        throw markRpcDeliveryUnknown(new Error('RPC response timed out after send'))
      }
      if (method === 'files.pathsExist') {
        return [{ exists: false }, { exists: true }]
      }
      throw new Error(`Unexpected method: ${method}`)
    })

    await runHostMutation(explorerRename, makeContext(client), {
      target,
      from: 'a.txt',
      to: 'b.txt'
    })
    expect(renameCount).toBe(1)
  })
})
