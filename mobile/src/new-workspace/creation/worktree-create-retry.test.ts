import { describe, expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { LogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { createWorktreeWithNameRetry } from './worktree-create-retry'

const HOST_LEDGER_FULL_MESSAGE =
  'Too many worktree creations are still in progress or within their retry retention window; retry shortly.'

function scriptedClient(replies: (RpcResponse | Error)[]): { client: RpcClient; methods: string[] } {
  const methods: string[] = []
  const client: RpcClient = {
    ...createFakeRpcClient(),
    sendRequest: async (method) => {
      methods.push(method)
      const reply = replies.shift()
      if (!reply) {
        throw new Error(`unexpected ${method}`)
      }
      if (reply instanceof Error) {
        throw reply
      }
      return reply
    }
  }
  return { client, methods }
}

function refusal(code: string, message: string): RpcResponse {
  return { id: 'rpc-1', ok: false, error: { code, message } }
}

describe('createWorktreeWithNameRetry', () => {
  it.each([
    { method: 'worktree.create', agentLaunch: undefined },
    {
      method: 'agent.launch',
      agentLaunch: { agent: 'claude' as const, supported: { replay: false } }
    }
  ])('shows localized copy for a full host create ledger via $method, without retrying', async ({
    method,
    agentLaunch
  }) => {
    const { client, methods } = scriptedClient([
      refusal('mutation_ledger_full', HOST_LEDGER_FULL_MESSAGE)
    ])

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: false,
      agentLaunch
    })

    expect(result).toEqual({ error: 'This host is busy — try again shortly.' })
    expect(methods).toEqual([method])
  })

  it('keeps the host message for other refusals', async () => {
    const { client } = scriptedClient([refusal('runtime_error', 'Repository not found')])

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: false
    })

    expect(result).toEqual({ error: 'Repository not found' })
  })

  it('keeps a full ledger refusal on a resend marked replayed, so the form warns it may exist', async () => {
    const { client, methods } = scriptedClient([
      new LogicalClientCutoverError(),
      refusal('mutation_ledger_full', HOST_LEDGER_FULL_MESSAGE)
    ])

    const result = await createWorktreeWithNameRetry({
      client,
      baseName: 'feature',
      buildParams: (name) => ({ repo: 'id:repo-1', name }),
      worktreeCreateIdempotency: { dedupeTtlMs: 60_000 },
      mintMutationId: () => 'mutation-1'
    })

    expect(result).toEqual({ error: 'This host is busy — try again shortly.', replayed: true })
    expect(methods).toEqual(['worktree.create', 'worktree.create'])
  })
})
