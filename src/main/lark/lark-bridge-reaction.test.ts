import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_c1d2e3f4a5b60001'
const APP_PIP = 'cli_c1d2e3f4a5b60002'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makeTestSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: { externalId: string; prompt: string }[] = []

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: { prompt: string }
    ) => {
      linked.add(key.externalId)
      starts.push({ externalId: key.externalId, prompt: input.prompt })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async () => ({ outcome: 'accepted' as const }),
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam

  return { seam, starts }
}

describe('Lark acknowledgement reaction', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
    for (const service of services.splice(0)) {
      service.stop()
    }
    for (const server of servers.splice(0)) {
      await server.close()
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('acknowledges inbound messages with OnIt without 231001 errors while surfacing real permission failures in apiErrors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-reaction-test-'))
    dirs.push(dir)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    server.registerApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip',
      reactionError: {
        httpStatus: 400,
        code: 231002,
        msg: 'The operator has no permission to react on the specific message.'
      }
    })
    await server.start()
    servers.push(server)

    const bots = [
      makeTestBot({ id: 'bot-scout', name: 'Scout' }),
      makeTestBot({ id: 'bot-pip', name: 'Pip' })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeTestSeam()

    await credStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await credStore.saveApp({
      appId: APP_PIP,
      appSecret: 'sec_pip_2',
      region: 'feishu',
      botId: 'bot-pip',
      ownerOpenId: 'ou_owner_ada',
      botOpenId: 'ou_bot_pip',
      botName: 'Pip'
    })

    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await server.waitForClient(APP_PIP)

    await server.pushEvent(APP_SCOUT, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_ok',
        chat_id: 'oc_dm_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'ack reaction check' })
      }
    })
    await vi.waitFor(() =>
      expect(server.reactions).toContainEqual({ messageId: 'om_rx_ok', emojiType: 'OnIt' })
    )
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    expect((await service.listAppStates()).find((a) => a.appId === APP_SCOUT)?.apiErrors).toEqual(
      []
    )

    await server.pushEvent(APP_PIP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_ada' }, sender_type: 'user' },
      message: {
        message_id: 'om_rx_231002',
        chat_id: 'oc_dm_pip_rx',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'pip permission error check' })
      }
    })
    await vi.waitFor(() =>
      expect(fake.starts.some((s) => s.prompt === 'pip permission error check')).toBe(true)
    )
    await vi.waitFor(async () => {
      const pip = (await service.listAppStates()).find((a) => a.appId === APP_PIP)
      expect(pip?.apiErrors).toContainEqual(
        expect.objectContaining({
          path: '/open-apis/im/v1/messages/om_rx_231002/reactions',
          httpStatus: 400,
          code: 231002
        })
      )
    })
  })
})
