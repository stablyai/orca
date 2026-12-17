import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-bridge'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'

const APP_SCOUT = 'cli_a1b2c3d4e5f60001'
const FIXED_NOW = 1_700_000_000_000
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Feishu/Lark send-as-bot permission detection and recovery', () => {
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
    services.splice(0).forEach((service) => service.stop())
    await Promise.all(servers.splice(0).map((server) => server.close()))
    dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
    if (previousSecretStore) {
      Object.defineProperty(globalThis, SECRET_STORE_SLOT, previousSecretStore)
    } else {
      Reflect.deleteProperty(globalThis, SECRET_STORE_SLOT)
    }
  })

  it('detects missing send-as-bot permission on connect/recheck and runtime 99991672 refusal, stops retrying, and clears on recovery', async () => {
    const server = new FakeLarkServer()
    servers.push(server)
    await server.start()

    const appConfig = {
      appId: APP_SCOUT,
      appSecret: 'sec_perm_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 2,
      sendAsBotMissing: true,
      chats: [{ chatId: 'oc_dm_perm', name: 'DM', members: [] }]
    }
    server.registerApp(appConfig)

    // 1. Probe (connect / Check again) detects missing im:message:send_as_bot via GET /application/v6/scopes.
    const probeClient = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec_perm_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })
    expect(await probeClient.probeAccess()).toMatchObject({
      status: 'connected',
      appEnabled: true,
      canSendReplies: false
    })

    // 2. Startup syncSavedApps detects missing permission via GET /application/v6/scopes at connect.
    const dir = mkdtempSync(join(tmpdir(), 'lark-perm-e2e-'))
    dirs.push(dir)
    const rows: JournalConnectorReplyRow[] = []
    const journal: ConnectorReplyJournal = {
      read: async () => [...rows],
      readOwed: async (account) =>
        rows.filter((r) => r.account === account && r.fill !== undefined),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        for (const k of keys) {
          const idx = rows.findIndex(
            (r) => r.account === k.account && r.deliveryId === k.deliveryId
          )
          if (idx !== -1) {
            rows.splice(idx, 1)
          }
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal seam stub for drainer-only test.
    const seam = { watch: () => () => {} } as unknown as ExternalConversationSeam
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout', hostId: 'local' })
    const service = new LarkHostService({
      userDataPath: dir,
      credentialStore: new LarkCredentialStore(join(dir, 'apps.enc')),
      stateStore: new LarkStateStore(join(dir, 'state.sqlite')),
      getBots: () => [bot],
      seam: () => seam,
      host: () => ({}),
      replyJournal: () => journal,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 25,
      now: () => FIXED_NOW
    })
    services.push(service)

    await service.credentialStore.saveApp({
      appId: APP_SCOUT,
      appSecret: 'sec_perm_1',
      region: 'feishu',
      botId: bot.id,
      ownerOpenId: 'ou_owner_maya',
      groupMsgStatus: 'active',
      appEnabled: true
    })
    await service.start()
    await server.waitForClient(APP_SCOUT)
    await vi.waitFor(async () => {
      expect((await service.listAppStates(bot.id))[0]?.canSendReplies).toBe(false)
    })

    // 3. Runtime fallback: if scopes check had failed transiently, a real 99991672 send refusal flips
    //    canSendReplies to false, marks the outbox row done without retrying, and next send clears it.
    await service.updateAppMetadata(APP_SCOUT, { canSendReplies: true })
    server.registerApp({
      ...appConfig,
      scopesError: { httpStatus: 503, code: 99991401, msg: 'service unavailable' }
    })
    expect((await probeClient.probeAccess()).canSendReplies).toBeUndefined()

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_perm_refused',
        conversation: { source: 'lark', externalId: `${APP_SCOUT}:oc_dm_perm` },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'om_perm_refused',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'Refused with 99991672.',
          answerDeliveryId: 'om_perm_refused',
          filledAt: FIXED_NOW
        }
      })

      await service.bridge.drainReplies(APP_SCOUT)
      expect(rows).toHaveLength(0)
      await vi.waitFor(async () => {
        expect((await service.listAppStates(bot.id))[0]?.canSendReplies).toBe(false)
      })

      // 4. Re-enabling send permission clears state on the next successful send.
      server.registerApp({ ...appConfig, sendAsBotMissing: false })
      rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: 'om_perm_ok',
        conversation: { source: 'lark', externalId: `${APP_SCOUT}:oc_dm_perm` },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'om_perm_ok',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'Delivered after permission enabled.',
          answerDeliveryId: 'om_perm_ok',
          filledAt: FIXED_NOW
        }
      })
      await service.bridge.drainReplies(APP_SCOUT)
      expect(rows).toHaveLength(0)
      expect(server.ops.some((op) => op.kind === 'send' && op.targetId === 'oc_dm_perm')).toBe(true)
      await vi.waitFor(async () => {
        expect((await service.listAppStates(bot.id))[0]?.canSendReplies).toBe(true)
      })
    } finally {
      warnSpy.mockRestore()
    }
  })
})
