// Only an action's checks read may start the host's stopped WSL distro (E9); a timer or prefetch never does.
import { expect, it } from 'vitest'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { fetchPRCheckDetails, fetchPRChecks } from './github-pr-rpc'

async function sentChecksParams(args: {
  refresh?: boolean
  background?: boolean
}): Promise<unknown> {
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

async function sentCheckDetailParams(args: { wakeWslDistro?: boolean }): Promise<unknown> {
  let params: unknown
  const client: UnvalidatedRpcRequestPort = {
    sendRequest: async (_method, sent): Promise<RpcResponse> => {
      params = sent
      return { id: '1', ok: true, result: null }
    }
  }
  await fetchPRCheckDetails(client, 'repo-1::/tmp/wt', { checkRunId: 42, ...args })
  return params
}

it('asks the host to start a stopped distro only for an action read', async () => {
  expect(await sentChecksParams({ refresh: true })).toMatchObject({ wakeWslDistro: true })
  expect(await sentChecksParams({ background: true })).not.toHaveProperty('wakeWslDistro')
  expect(await sentChecksParams({})).not.toHaveProperty('wakeWslDistro')
})

it('asks the host to start a stopped distro only when check details explicitly wake', async () => {
  expect(await sentCheckDetailParams({ wakeWslDistro: true })).toMatchObject({
    wakeWslDistro: true
  })
  expect(await sentCheckDetailParams({ wakeWslDistro: false })).not.toHaveProperty('wakeWslDistro')
  expect(await sentCheckDetailParams({})).not.toHaveProperty('wakeWslDistro')
})
