import { describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  forgetHostInstallation,
  readDirectPairingInstallations,
  recordHostInstallation
} from '../host-descriptors/direct-pairing-installations'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../transport/rpc/unvalidated-rpc-request-port'
import {
  readBotComputerAnswers,
  withoutRelayedTwins,
  type BotLinkComputerAnswer
} from './bot-link-host-reads'
import { hostBotsKey } from './host-bots-read'

const CLONE: ExecutionHostId = 'runtime:clone'
const OLD: ExecutionHostId = 'runtime:old'

function computer(input: { ownBots: boolean; relayed: object[] }) {
  const client = createFakeRpcClient({ getGeneration: () => 1, getLastConnectedAt: () => 100 })
  client.sendRequest = vi.fn(
    async (
      method: string,
      _params?: unknown,
      options?: SendRequestOptions
    ): Promise<RpcResponse> => {
      const execHost = options?.envelope?.executionHost
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          result: {
            runtimeId: 'rt-desk',
            capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY, MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
            hostDescriptor: { installationId: 'store' }
          }
        }
      }
      if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
        return { id: 'relay', ok: true, result: { hosts: input.relayed } }
      }
      if (method === 'bots.list' && (execHost !== undefined || input.ownBots)) {
        return {
          id: 'bots',
          ok: true,
          result: {
            botsEnabled: true,
            bots: [],
            hideBotCreatedWorkspaces: false,
            botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW,
            waits: {},
            needsYou: {}
          }
        }
      }
      return { id: 'other', ok: false, error: { code: 'unavailable', message: method } }
    }
  )
  return client
}

const server = (hostId: ExecutionHostId, relay: string, runtimeId: string) => ({
  hostId,
  label: hostId,
  health: relay === 'ready' ? 'available' : 'error',
  installationId: 'store',
  runtimeId,
  relay
})

describe('readBotComputerAnswers runtimeId', () => {
  it('names a process only for a computer whose bots it just listed', async () => {
    const relayed = [server(CLONE, 'ready', 'rt-clone'), server(OLD, 'update-needed', 'rt-old')]
    const live = await readBotComputerAnswers(computer({ ownBots: true, relayed }), 'desk')
    expect(live.map((entry) => entry.runtimeId)).toEqual(['rt-desk', 'rt-clone', undefined])
    // A half-open connection after a restart answers status from its cache but fails the list.
    const halfOpen = await readBotComputerAnswers(computer({ ownBots: false, relayed }), 'desk')
    expect(halfOpen[0]).toMatchObject({ installationId: 'store', answer: { kind: 'unreadable' } })
    expect(halfOpen[0]).not.toHaveProperty('runtimeId')
  })
})

describe('withoutRelayedTwins', () => {
  const answer = (
    pairedHostId: string,
    executionHost: ExecutionHostId,
    runtimeId?: string
  ): BotLinkComputerAnswer => ({
    key: hostBotsKey(pairedHostId, executionHost),
    pairedHostId,
    executionHost,
    installationId: 'store',
    ...(runtimeId ? { runtimeId } : {}),
    answer: { kind: 'unreachable' }
  })

  it('keeps a relayed clone beside the copy this phone pairs with directly', () => {
    const direct = answer('direct', LOCAL_EXECUTION_HOST_ID, 'rt-1')
    const keys = (answers: BotLinkComputerAnswer[]) =>
      withoutRelayedTwins(answers, new Map()).map((entry) => entry.key)
    expect(keys([direct, answer('desk', CLONE, 'rt-2')])).toHaveLength(2)
    expect(keys([direct, answer('desk', CLONE, 'rt-1')])).toEqual([direct.key])
    expect(keys([direct, answer('desk', CLONE)])).toEqual([direct.key])
    // Two desktops relaying two copies keep both.
    expect(keys([answer('a', CLONE, 'rt-1'), answer('b', OLD, 'rt-2')])).toHaveLength(2)
    // A direct pairing naming no process could be either copy, so it hides neither of two.
    const unknown = answer('direct', LOCAL_EXECUTION_HOST_ID)
    expect(keys([unknown, answer('a', CLONE, 'rt-1'), answer('b', OLD, 'rt-2')])).toHaveLength(3)
    expect(keys([answer('a', CLONE, 'rt-1'), unknown])).toEqual([unknown.key])
  })

  it('opens a restarted server once while a relay still names its old process', () => {
    recordHostInstallation('direct', 'store', 'rt-old')
    recordHostInstallation('direct', 'store', 'rt-new')
    const direct = answer('direct', LOCAL_EXECUTION_HOST_ID, 'rt-new')
    const keys = (relayedRuntimeId: string) =>
      withoutRelayedTwins(
        [direct, answer('desk', CLONE, relayedRuntimeId)],
        readDirectPairingInstallations()
      ).map((entry) => entry.key)
    expect(keys('rt-old')).toEqual([direct.key])
    // A real copy keeps its own process, so a link can still open on it.
    expect(keys('rt-copy')).toEqual([direct.key, hostBotsKey('desk', CLONE)])
    forgetHostInstallation('direct')
  })
})
