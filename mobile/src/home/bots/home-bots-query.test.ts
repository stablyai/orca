import { expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { triage } from '../../bots/send-to-bot/task-bot.test-fixture'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../../host-screen/catalog/host-list-queries'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryOptions } from '../../query/host-query'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { homeBotsQuery } from './home-bots-query'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

it('keeps the last bots when a read is refused while the computer reconnects', async () => {
  let state: ConnectionState = 'connected'
  let connectedAt = 1
  let name = 'Ivy'
  const client = {
    ...createFakeRpcClient(),
    getState: () => state,
    getLastConnectedAt: () => connectedAt,
    sendRequest: async (method: string) => {
      if (state !== 'connected') {
        throw new Error(`Not connected: ${method}`)
      }
      return rpcSuccess(
        '1',
        method === 'status.get'
          ? { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
          : { bots: [{ ...triage, name }], botsEnabled: true, needsYou: {} }
      )
    }
  }
  const cache = createOrcaQueryClient()
  const query = hostQueryOptions(
    homeBotsQuery,
    client,
    'desk',
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT
  )
  const read = () => cache.fetchQuery({ ...query, staleTime: 0 })
  const names = () =>
    cache
      .getQueryData(query.queryKey)
      ?.answers.map(({ answer }) =>
        answer.kind === 'bots' ? answer.bots.map((bot) => bot.name) : answer.kind
      )
  await read()
  expect(names()).toEqual([['Ivy']])

  state = 'reconnecting'
  await expect(read()).rejects.toThrow('Not connected')
  expect(names()).toEqual([['Ivy']])

  state = 'connected'
  connectedAt = 2
  name = 'Juno'
  await read()
  expect(names()).toEqual([['Juno']])
  cache.clear()
})
