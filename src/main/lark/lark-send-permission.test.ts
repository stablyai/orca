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
import { larkReplyAccount } from './lark-message-text'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { LarkApiError, LarkRestClient } from './lark-rest-client'
import {
  checkLarkHearsApps,
  isLarkPermanentSendFailure,
  recordLarkSendOutcome
} from './lark-send-permission'
import { saveAndConnectLarkApp } from './lark-setup-service'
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

  it('accepts legacy im:message:send, detects missing scope on probe and runtime 99991672, keeps 230027 retrying, serializes concurrent outcomes, and preserves canSendReplies on reconnect 503', async () => {
    const server = new FakeLarkServer()
    servers.push(server)
    await server.start()

    const appConfig = {
      appId: APP_SCOUT,
      appSecret: 'sec_perm_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout',
      activateStatus: 2,
      chats: [{ chatId: 'oc_dm_perm', name: 'DM', members: [] }]
    }
    const probeClient = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec_perm_1',
      region: 'feishu',
      baseUrl: server.baseUrl
    })

    // 1. Legacy im:message:send alone counts as granted (no false warning or flapping on Check again).
    server.registerApp({
      ...appConfig,
      scopes: [{ scope_name: 'im:message:send', grant_status: 1 }]
    })
    expect(await probeClient.probeAccess()).toMatchObject({
      status: 'connected',
      appEnabled: true,
      canSendReplies: true
    })

    // 2. Missing send permission is caught by probeAccess (connect / Check again).
    server.registerApp({ ...appConfig, sendAsBotMissing: true })
    expect(await probeClient.probeAccess()).toMatchObject({
      status: 'connected',
      appEnabled: true,
      canSendReplies: false
    })

    // 3. Transient scopes endpoint error fails open (undefined), and runtime 99991672 + 230027
    //    refusals flip canSendReplies to false, mark rows done, and clear on next successful send.
    server.registerApp({
      ...appConfig,
      sendAsBotMissing: true,
      scopesError: { httpStatus: 503, code: 99991401, msg: 'service unavailable' }
    })
    expect((await probeClient.probeAccess()).canSendReplies).toBeUndefined()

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

    const pushRow = (id: string, prose: string) =>
      rows.push({
        account: larkReplyAccount(APP_SCOUT),
        deliveryId: id,
        conversation: { source: 'lark', externalId: `${APP_SCOUT}:oc_dm_perm` },
        sessionId: 's1',
        epoch: 'e1',
        messageId: id,
        queued: false,
        fill: { outcome: 'answered', prose, answerDeliveryId: id, filledAt: FIXED_NOW }
      })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // Runtime 99991672 refusal flips state and stops retrying.
      pushRow('om_perm_99991672', 'Refused with 99991672.')
      await service.bridge.drainReplies(APP_SCOUT)
      expect(rows).toHaveLength(0)
      await vi.waitFor(async () => {
        expect((await service.listAppStates(bot.id))[0]?.canSendReplies).toBe(false)
      })

      // Recovery on next successful send clears canSendReplies.
      server.registerApp({ ...appConfig, sendAsBotMissing: false })
      pushRow('om_perm_ok', 'Delivered after permission enabled.')
      await service.bridge.drainReplies(APP_SCOUT)
      expect(rows).toHaveLength(0)
      await vi.waitFor(async () => {
        expect((await service.listAppStates(bot.id))[0]?.canSendReplies).toBe(true)
      })

      // 230027 (can be external-group capability) does not flip the app-wide card and retries.
      server.registerApp({
        ...appConfig,
        sendErrors: [{ httpStatus: 400, code: 230027, msg: 'Lack of necessary permissions' }]
      })
      pushRow('om_perm_230027', 'Retried after 230027.')
      await service.bridge.drainReplies(APP_SCOUT)
      await vi.waitFor(() => expect(rows).toHaveLength(0))
      expect((await service.listAppStates(bot.id))[0]?.canSendReplies).toBe(true)

      // Concurrent missing_permission followed by sent before the first write settles resolves to true.
      const cached = (await service.credentialStore.getApp(APP_SCOUT))!
      recordLarkSendOutcome(service.updateAppMetadata.bind(service), cached, 'missing_permission')
      recordLarkSendOutcome(service.updateAppMetadata.bind(service), cached, 'sent')
      // Reading through the serialized credential store waits for both queued writes to settle.
      expect((await service.credentialStore.getApp(APP_SCOUT))?.canSendReplies).toBe(true)

      // Reconnecting the same installation while GET /scopes returns 503 preserves known canSendReplies: false.
      await service.updateAppMetadata(APP_SCOUT, { canSendReplies: false })
      server.registerApp({
        ...appConfig,
        scopesError: { httpStatus: 503, code: 99991401, msg: 'service unavailable' }
      })
      const reconnected = await saveAndConnectLarkApp(service, async () => undefined, {
        botId: bot.id,
        appId: APP_SCOUT,
        appSecret: 'sec_perm_1',
        region: 'feishu',
        replaceAppId: APP_SCOUT
      })
      expect(reconnected.status).toBe('connected')
      expect((await service.credentialStore.getApp(APP_SCOUT))?.canSendReplies).toBe(false)

      // Inside serialized saveApp, an undefined canSendReplies preserves a newer concurrent true update.
      const beforeUpdate = (await service.credentialStore.getApp(APP_SCOUT))!
      const flipTrue = service.updateAppMetadata(APP_SCOUT, { canSendReplies: true })
      const savedAfter = service.credentialStore.saveApp({
        appId: beforeUpdate.appId,
        appSecret: beforeUpdate.appSecret,
        region: beforeUpdate.region,
        botId: beforeUpdate.botId,
        ownerOpenId: beforeUpdate.ownerOpenId,
        groupMsgStatus: beforeUpdate.groupMsgStatus,
        appEnabled: beforeUpdate.appEnabled
      })
      await Promise.all([flipTrue, savedAfter])
      expect((await service.credentialStore.getApp(APP_SCOUT))?.canSendReplies).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('whether an app may hear other apps in groups', () => {
  const HEAR = 'im:message.group_at_msg.include_bot:readonly'
  const hears = (scopes: unknown): Promise<boolean | undefined> =>
    checkLarkHearsApps({ authedGet: async () => ({ code: 0, data: { scopes } }) })

  it('says no only when Feishu/Lark lists the permissions without it', async () => {
    expect(await hears([{ scope_name: HEAR, grant_status: 1 }])).toBe(true)
    expect(
      await hears([{ scope_name: 'im:message.group_msg.include_bot:read', grant_status: 1 }])
    ).toBe(true)

    expect(await hears([{ scope_name: 'im:message.group_at_msg:readonly', grant_status: 1 }])).toBe(
      false
    )
    expect(await hears([{ scope_name: HEAR, grant_status: 2 }])).toBe(false)

    expect(await hears(undefined)).toBeUndefined()
    for (const refusal of [
      new Error('offline'),
      new LarkApiError({
        httpStatus: 401,
        code: 99991663,
        apiMessage: 'invalid token',
        path: '/scopes'
      })
    ]) {
      expect(
        await checkLarkHearsApps({
          authedGet: async () => {
            throw refusal
          }
        })
      ).toBeUndefined()
    }
  })
})

describe('isLarkPermanentSendFailure', () => {
  const apiErr = (httpStatus: number, code: number | null, apiMessage = 'refused') =>
    new LarkApiError({ httpStatus, code, apiMessage, path: '/open-apis/im/v1/messages' })

  it('classifies non-transient structured 4xx send rejections as permanent while keeping retryable errors retried', () => {
    for (const permanent of [
      apiErr(400, 230050, 'The reply message is not available'),
      apiErr(400, 230004, 'message not found'),
      apiErr(400, 230025, 'message content exceeds limit'),
      apiErr(400, 230028, 'content violates policy'),
      apiErr(400, 230099, 'Failed to create card content'),
      apiErr(400, 230002, 'bot not in group'),
      apiErr(400, 232009, 'chat already dissolved'),
      apiErr(
        400,
        99991672,
        'Access denied. One of the following scopes is required: [im:message:send_as_bot].'
      )
    ]) {
      expect(isLarkPermanentSendFailure(permanent)).toBe(true)
    }

    for (const retryable of [
      new Error('network reset'),
      apiErr(400, 230027, 'Lack of necessary permissions'),
      apiErr(400, 99991672, 'One of the following scopes is required: [im:resource].'),
      apiErr(400, 230020, 'This operation triggers the frequency limit.'),
      apiErr(400, 230006, 'bot ability is not activated'),
      apiErr(400, 230049, 'The message is being sent'),
      apiErr(429, 99991400, 'too many requests'),
      apiErr(429, 99991403, 'monthly api quota exceeded'),
      apiErr(200, 99991403, 'monthly api quota exceeded'),
      apiErr(408, null, 'request timeout'),
      apiErr(403, null, 'Forbidden'),
      apiErr(404, null, 'Not Found'),
      apiErr(500, 99991401, 'internal error'),
      apiErr(503, 99991401, 'service unavailable'),
      apiErr(401, 99991663, 'invalid token'),
      apiErr(400, 99991663, 'token expired'),
      apiErr(400, 10003, 'invalid app credentials')
    ]) {
      expect(isLarkPermanentSendFailure(retryable)).toBe(false)
    }
  })
})
