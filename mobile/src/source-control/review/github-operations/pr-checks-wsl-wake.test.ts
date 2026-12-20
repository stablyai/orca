// Only an action's checks read may start the host's stopped WSL distro (E9); a timer read never does.
import { expect, it } from 'vitest'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { fetchPRChecks } from './github-pr-rpc'

async function sentParams(args: { refresh?: boolean; background?: boolean }): Promise<unknown> {
  let params: unknown
  const client: UnvalidatedRpcRequestPort = {
    sendRequest: async (_method, sent): Promise<RpcResponse> => {
      params = sent
      return { id: '1', ok: true, result: [] }
    }
  }
  await fetchPRChecks(client, 'repo-1::/tmp/wt', { prNumber: 7, ...args })
  return params
}

it('asks the host to start a stopped distro only for an action read', async () => {
  expect(await sentParams({ refresh: true })).toMatchObject({ wakeWslDistro: true })
  expect(await sentParams({ background: true })).not.toHaveProperty('wakeWslDistro')
  expect(await sentParams({})).not.toHaveProperty('wakeWslDistro')
})
