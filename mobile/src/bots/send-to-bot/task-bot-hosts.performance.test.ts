// Guards the class of #69639 for phone Tasks: opening one task after another must not list each
// computer's bots again.
import { describe, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import {
  countIo,
  expectIoAtScale
} from '../../../../src/shared/testing/operation-count.test-support'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { readTaskBotsOnce } from './task-bot-hosts'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))

function computerWithoutBots(hostKey: string, botsEnabled: boolean) {
  const client = createFakeRpcClient()
  const methods: string[] = []
  client.sendRequest = async (method) => {
    methods.push(method)
    return rpcSuccess(
      '1',
      method === 'status.get'
        ? { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] }
        : { bots: [], botsEnabled, hideBotCreatedWorkspaces: false }
    )
  }
  return { client, hostKey, methods }
}

describe('phone Tasks bot reads per connection', () => {
  it('lists a computer once, then opens N and 10N more tasks without a request', async () => {
    const io = countIo()
    try {
      for (const botsEnabled of [true, false]) {
        await expectIoAtScale(
          async (size) => {
            const computer = computerWithoutBots(`desk-${botsEnabled}-${size}\nlocal`, botsEnabled)
            const { client, hostKey } = computer
            await readTaskBotsOnce({ hostId: 'local', hostKey, client }, client)
            expect(computer.methods.filter((method) => method === 'bots.list')).toHaveLength(1)
            io.spy('rpc', client, 'sendRequest')
            return computer
          },
          async ({ client, hostKey }, size) => {
            for (let opened = 0; opened < size; opened += 1) {
              await readTaskBotsOnce({ hostId: 'local', hostKey, client }, client)
            }
          },
          { n: 2, ceiling: { fs: 0, rpc: 0, sql: 0 }, io }
        )
      }
    } finally {
      io.restore()
    }
  })
})
