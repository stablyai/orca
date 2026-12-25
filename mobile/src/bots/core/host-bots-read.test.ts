import { describe, expect, it } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { makeTestBot } from '../../../../src/shared/bots/bot.test-fixture'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { publishHostBots, readHostBotIndex } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'
import { ensureBotHomeChat, hostBotsKey, readHostBots } from './host-bots-read'
import { forgetKeptBots } from '../hosts/kept-server-bot-listings'

describe('ensureBotHomeChat', () => {
  it('names the agent release a refused Home Chat needs', async () => {
    const client = createFakeRpcClient()
    const opened = ensureBotHomeChat(client, 'bot-1')
    // The host's reply when a bot's Hermes is older than chats support (#46838).
    client.requests[0]?.resolve({
      id: 'rpc-1',
      ok: false,
      error: {
        code: 'runtime_error',
        message: 'Your Hermes CLI on this computer is 0.20.5. Chats need 0.23.0 or newer.',
        data: {
          refusal: {
            code: 'structured_agent_session_unsupported',
            details: {
              reason: 'hostUnsupported',
              agentInstallation: {
                agent: 'hermes',
                installedVersion: '0.20.5',
                minimumVersion: '0.23.0'
              }
            }
          }
        }
      }
    })

    // The refusal's own facts, not its copy.
    const { refusal } = await opened
    expect(refusal).toContain('Hermes')
    expect(refusal).toContain('0.20.5')
    expect(refusal).toContain('0.23.0')
  })
})

it('cannot republish a removed computer’s bots from a late relay reply', async () => {
  const local = hostBotsKey('desk')
  const relay = hostBotsKey('desk', 'runtime:server')
  const other = hostBotsKey('desk-backup', 'runtime:server')
  const bot = phoneBotSchema.parse(makeTestBot())
  for (const key of ['desk', local, relay, other]) {
    publishHostBots(key, { bots: [bot], hideBotCreated: false })
  }
  const client = createFakeRpcClient()
  client.sendRequest = async (method) => {
    if (method === 'status.get') {
      return rpcSuccess('status', { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] })
    }
    forgetKeptBots('desk')
    return rpcSuccess('list', { bots: [bot], botsEnabled: true, hideBotCreatedWorkspaces: false })
  }

  expect(await readHostBots(client, relay)).toEqual({ kind: 'unreadable' })
  expect(readHostBotIndex('desk')).toBeNull()
  expect(readHostBotIndex(local)).toBeNull()
  expect(readHostBotIndex(relay)).toBeNull()
  expect(readHostBotIndex(other)).not.toBeNull()
})
