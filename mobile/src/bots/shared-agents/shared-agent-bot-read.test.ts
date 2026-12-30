import { expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import * as rpc from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { triage } from '../send-to-bot/task-bot.test-fixture'
import { readSharedAgentBot } from './shared-agent-bot-read'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

it("reads a shared agent from its host's answer, which leaves out the owner's own settings", async () => {
  const shared = { ...triage, id: 'bot-1', name: 'Ivy', agent: 'codex' }
  const client = rpc.createFakeRpcClient()
  client.sendRequest = async (method) =>
    rpc.rpcSuccess(
      '1',
      method === 'status.get'
        ? { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
        : { bots: [shared], botsEnabled: true, needsYou: {} }
    )
  const bot = await readSharedAgentBot(client, 'desk', { environmentId: 'env-1', botId: 'bot-1' })
  expect(bot).toMatchObject({ name: 'Ivy', agent: 'codex' })
})
