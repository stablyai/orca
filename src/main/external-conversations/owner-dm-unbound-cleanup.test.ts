import { LarkAppCleanup } from '../lark/lark-app-cleanup'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
import { LarkOwnerDmRoutingStore } from '../lark/lark-owner-dm-routing-store'
import { saveAndConnectLarkApp } from '../lark/lark-setup-service'
import { LarkStateStore } from '../lark/lark-state-store'
import type { DiscardableReplyJournal } from '../local-connectors/disconnect-replies'
import { ensureAgentSessionAttachmentClaimTables } from '../native-chat/agent-session-attachments/agent-session-attachment-claims'
import {
  enqueueFilledJournalConnectorReply,
  fillJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  discardJournalConnectorReplies,
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { migrateJournalDomainSchema } from '../native-chat/agent-session-journal/database/journal-domain-schema'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import Database from '../sqlite/sync-database'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import {
  BOT_OPEN_ID,
  FOLDER_ID,
  LARK_APP_ID,
  makeScoutBot,
  MEMBER_OPEN_ID,
  OWNER_OPEN_ID,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

function sidecarPathOf(credPath: string, appId: string): string {
  return `${credPath}.owner-${createHash('sha256').update(appId).digest('hex')}`
}

function createRealDiscardableSqlJournal(dbPath: string, getNow: () => number) {
  const db = new Database(dbPath)
  migrateJournalDomainSchema(db)
  ensureAgentSessionAttachmentClaimTables(db)
  const discardCalls: string[] = []
  const journal: DiscardableReplyJournal = {
    read: async (id) =>
      readJournalConnectorReplies(db).filter((r) => id === undefined || r.sessionId === id),
    readOwed: async (account, after, limit) =>
      readOwedJournalConnectorReplies(db, account, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, getNow()) > 0,
    enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row),
    sent: async (keys) => sentJournalConnectorReplies(db, keys, getNow()),
    discardAccount: async (account) => {
      discardCalls.push(account)
      return discardJournalConnectorReplies(db, account) > 0
    }
  }
  const snapshot = async (appId: string) => {
    const ordinaryAccount = `lark:${appId}`
    const ownerAccount = `lark-owner-dm:${appId}`
    const owedOrdinary = (await journal.readOwed(ordinaryAccount, null, 50)).map(
      (r) => r.deliveryId
    )
    const owedOwner = (await journal.readOwed(ownerAccount, null, 50)).map((r) => r.deliveryId)
    const allRows = await journal.read()
    const totalOrdinary = allRows
      .filter((r) => r.account === ordinaryAccount)
      .map((r) => r.deliveryId)
    const totalOwner = allRows.filter((r) => r.account === ownerAccount).map((r) => r.deliveryId)
    return {
      owedOrdinary,
      owedOwner,
      totalOrdinary,
      totalOwner
    }
  }
  return {
    journal,
    discardCalls,
    snapshot,
    close: () => db.close()
  }
}

describe('PR #86252 Review 4 Group 2 (5066715827): discard with absent activeBindings vs active-binding and replacement controls', () => {
  const { cleanups } = ownerDmRegressionContext()

  async function setupEnv(name: string) {
    setSecretStore({
      isEncryptionAvailable: () => true,
      describeProtectionGap: () => null,
      encryptString: (text) => Buffer.from(text),
      decryptString: (bytes) => bytes.toString()
    })
    const botA = makeScoutBot([
      { id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    botA.id = 'bot-g2-a'
    botA.chatSessionId = HOME_CHAT_ID
    botA.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]

    const botB: Bot = makeTestBot({
      id: 'bot-g2-b',
      name: 'ReplacementG2',
      folderWorkspaceId: FOLDER_ID,
      members: [{ id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID }],
      larkApps: []
    })
    botB.chatSessionId = HOME_CHAT_ID

    let activeBots: Bot[] = [botA]
    let activeSvc: LarkHostService | null = null
    const h = createRealSeamHarness(botA, () => activeSvc?.repliesFilled())
    const sqlOutbox = createRealDiscardableSqlJournal(join(h.dir, 'real-outbox.db'), h.getNow)
    cleanups.push(
      () => h.close(),
      () => sqlOutbox.close(),
      h.installChatHost()
    )
    const selected = testOrcaSessionId('00000981')
    h.addOwnerChat(selected)

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: `sec_r4g2_${name}`,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    await server.start()
    cleanups.push(() => server.close())

    const credPath = join(h.dir, 'apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    const sidecarPath = sidecarPathOf(credPath, LARK_APP_ID)
    const credStore = new LarkCredentialStore(credPath)
    const saved = await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: `sec_r4g2_${name}`,
      region: 'lark',
      botId: botA.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })
    await new LarkOwnerDmRoutingStore(credPath).save(saved)

    const makeSvc = (storeOverride?: LarkCredentialStore) => {
      const svc = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => activeBots,
        seam: () => h.seam,
        host: () => h.host,
        ownerDmChats: runtimeLarkOwnerDmChats({
          ...h.ownerDmRuntime,
          parts: {
            ...h.ownerDmRuntime.parts,
            bots: { ...h.ownerDmRuntime.parts.bots, records: { list: () => activeBots } }
          }
        }),
        credentialStore: storeOverride ?? credStore,
        stateStore: new LarkStateStore(statePath),
        replyJournal: () => sqlOutbox.journal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        connectRetryBaseMs: 60_000,
        now: h.getNow
      })
      activeSvc = svc
      return svc
    }

    cleanups.push(async () => {
      if (activeSvc) {
        await activeSvc.stateStore.flush().catch(() => {})
        activeSvc.stop()
      }
    })

    const enqueueBoth = async (opts: {
      prefix: string
      bindingId: string | undefined
      pairingId: string
      installationId: string
    }) => {
      const memberExtId = larkConversationExternalId(LARK_APP_ID, `oc_ord_${opts.prefix}`)
      const ownerExtId = larkConversationExternalId(
        LARK_APP_ID,
        larkOwnerDmContainer({
          pairingId: opts.pairingId,
          installationId: opts.installationId,
          ownerOpenId: OWNER_OPEN_ID,
          chatId: `oc_own_${opts.prefix}`,
          sessionId: selected
        })
      )
      await sqlOutbox.journal.enqueueFilled!({
        account: `lark:${LARK_APP_ID}`,
        deliveryId: `d_ord_${opts.prefix}`,
        conversation: { source: 'lark', externalId: memberExtId },
        sessionId: HOME_CHAT_ID,
        prose: `ordinary reply ${opts.prefix}`,
        filledAt: h.getNow(),
        ...(opts.bindingId !== undefined ? { bindingId: opts.bindingId } : {})
      })
      await sqlOutbox.journal.enqueueFilled!({
        account: `lark-owner-dm:${LARK_APP_ID}`,
        deliveryId: `d_own_${opts.prefix}`,
        conversation: { source: 'lark', externalId: ownerExtId },
        sessionId: selected,
        prose: `owner reply ${opts.prefix}`,
        filledAt: h.getNow(),
        ...(opts.bindingId !== undefined ? { bindingId: opts.bindingId } : {})
      })
    }

    return {
      botA,
      botB,
      selected,
      h,
      server,
      credPath,
      sidecarPath,
      credStore,
      saved,
      sqlOutbox,
      makeSvc,
      enqueueBoth,
      setBots: (next: Bot[]) => {
        activeBots = next
      }
    }
  }

  it.each(['disconnect', 'forget'] as const)(
    '2A (%s): when first getApp fails before bind, removing app clears both SQLite queues without sending',
    async (action) => {
      const s = await setupEnv(`2a_${action}`)
      await s.enqueueBoth({
        prefix: `2a_${action}`,
        bindingId: s.saved.installationId,
        pairingId: s.saved.ownerDmBindingId!,
        installationId: s.saved.installationId!
      })
      const before = await s.sqlOutbox.snapshot(LARK_APP_ID)
      const sidecarBefore = existsSync(s.sidecarPath)

      const getAppSpy = vi
        .spyOn(s.credStore, 'getApp')
        .mockRejectedValueOnce(new Error('transient_first_read_failed'))
      const svc = s.makeSvc()
      await svc.start()
      getAppSpy.mockRestore()

      const clientAfterFailedStart = svc.getRestClient(LARK_APP_ID) !== null
      const wsAfterFailedStart = svc.wsManager.getConnectionState(LARK_APP_ID)

      await (action === 'disconnect'
        ? svc.disconnectApp(LARK_APP_ID, { deleteCredentials: true })
        : svc.forgetBot(s.botA.id))

      await svc.bridge.drainReplies(LARK_APP_ID)

      const after = await s.sqlOutbox.snapshot(LARK_APP_ID)
      const primaryAfter = await s.credStore.getApp(LARK_APP_ID)
      const sidecarAfter = existsSync(s.sidecarPath)
      const sendOps = s.server.ops.filter((op) => op.kind === 'send' || op.kind === 'reply')

      console.log(
        `EVIDENCE_R4_G2A_${action.toUpperCase()}`,
        JSON.stringify({
          sidecarBefore,
          before,
          clientAfterFailedStart,
          wsAfterFailedStart,
          discardCalls: [...s.sqlOutbox.discardCalls],
          primaryAfter,
          sidecarAfter,
          after,
          actualSendCount: sendOps.length
        })
      )

      expect(sidecarBefore).toBe(true)
      expect(before.owedOrdinary).toEqual([`d_ord_2a_${action}`])
      expect(before.owedOwner).toEqual([`d_own_2a_${action}`])
      expect(clientAfterFailedStart).toBe(false)
      expect(s.sqlOutbox.discardCalls).toEqual([
        `lark-owner-dm:${LARK_APP_ID}`,
        `lark:${LARK_APP_ID}`
      ])
      expect(primaryAfter).toBeNull()
      expect(sidecarAfter).toBe(false)
      expect(after.owedOrdinary).toEqual([])
      expect(after.owedOwner).toEqual([])
      expect(after.totalOrdinary).toEqual([])
      expect(after.totalOwner).toEqual([])
      expect(sendOps).toHaveLength(0)
    }
  )

  it('cleans a failed reinstallation even when the same host retains its previous removal tombstone', async () => {
    const s = await setupEnv('tombstone_reinstall')
    const svc = s.makeSvc()
    let current = s.saved
    for (const prefix of ['first', 'second']) {
      const fail = vi
        .spyOn(s.credStore, 'getApp')
        .mockRejectedValueOnce(new Error('synthetic initial read failure'))
      expect(await svc.connectAppWithRetry(current)).toBe(false)
      fail.mockRestore()
      await s.enqueueBoth({
        prefix,
        bindingId: undefined,
        installationId: current.installationId!,
        pairingId: current.ownerDmBindingId!
      })
      await svc.disconnectApp(LARK_APP_ID, { deleteCredentials: true })
      const rows = await s.sqlOutbox.snapshot(LARK_APP_ID)
      expect(rows.totalOrdinary).toEqual([])
      expect(rows.totalOwner).toEqual([])
      if (prefix === 'first') {
        current = await s.credStore.saveApp({
          appId: LARK_APP_ID,
          appSecret: s.saved.appSecret,
          region: 'lark',
          botId: s.botA.id,
          ownerOpenId: OWNER_OPEN_ID
        })
        expect(current.installationId).not.toBe(s.saved.installationId)
      }
    }
    expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(0)
  })

  it('2B: control — normal removal WITH activeBindings discards both SQLite queues, deletes primary+sidecar, and sends 0 messages', async () => {
    const s = await setupEnv('2b_normal')
    const svc = s.makeSvc()
    await svc.start()
    await s.server.waitForClient(LARK_APP_ID)
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))
    await s.enqueueBoth({
      prefix: '2b_normal',
      bindingId: s.saved.installationId,
      pairingId: s.saved.ownerDmBindingId!,
      installationId: s.saved.installationId!
    })
    const before = await s.sqlOutbox.snapshot(LARK_APP_ID)

    await svc.disconnectApp(LARK_APP_ID, { deleteCredentials: true })

    const after = await s.sqlOutbox.snapshot(LARK_APP_ID)
    const primaryAfter = await s.credStore.getApp(LARK_APP_ID)
    const sidecarAfter = existsSync(s.sidecarPath)
    const sendOps = s.server.ops.filter((op) => op.kind === 'send' || op.kind === 'reply')

    console.log(
      'EVIDENCE_R4_G2B_NORMAL_ACTIVE_BINDING',
      JSON.stringify({
        before,
        discardCalls: [...s.sqlOutbox.discardCalls],
        primaryAfter,
        sidecarAfter,
        after,
        actualSendCount: sendOps.length
      })
    )

    expect(before.owedOrdinary).toEqual(['d_ord_2b_normal'])
    expect(before.owedOwner).toEqual(['d_own_2b_normal'])
    expect(s.sqlOutbox.discardCalls).toEqual([
      `lark-owner-dm:${LARK_APP_ID}`,
      `lark:${LARK_APP_ID}`
    ])
    expect(primaryAfter).toBeNull()
    expect(sidecarAfter).toBe(false)
    expect(after.owedOrdinary).toEqual([])
    expect(after.owedOwner).toEqual([])
    expect(after.totalOrdinary).toEqual([])
    expect(after.totalOwner).toEqual([])
    expect(sendOps).toHaveLength(0)
  })

  it('2C: control — same App ID replaced by new installation protects new activeBindings and SQLite rows from stale old-installation cleanup', async () => {
    const s = await setupEnv('2c_replace')
    const svc = s.makeSvc()
    await svc.start()
    await s.server.waitForClient(LARK_APP_ID)
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))

    s.setBots([s.botB])
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const origGetAppsForBot = s.credStore.getAppsForBot.bind(s.credStore)
    const spy = vi.spyOn(s.credStore, 'getAppsForBot').mockImplementationOnce(async (botId) => {
      const rows = await origGetAppsForBot(botId)
      entered.resolve()
      await release.promise
      return rows
    })
    const forgetA = svc.forgetBot(s.botA.id)
    await entered.promise
    spy.mockRestore()

    s.server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_r4g2_botb',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReplacementG2'
    })
    await saveAndConnectLarkApp(
      svc,
      async (_id, updater) => {
        s.botB.larkApps = updater(s.botB).larkApps
      },
      {
        botId: s.botB.id,
        appId: LARK_APP_ID,
        appSecret: 'sec_r4g2_botb',
        region: 'lark',
        ownerOpenId: 'ou_owner_b'
      }
    )
    await s.server.waitForClient(LARK_APP_ID)
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))
    const credB = (await s.credStore.getApp(LARK_APP_ID))!
    expect(credB.installationId).not.toBe(s.saved.installationId)

    await s.enqueueBoth({
      prefix: '2c_botb',
      bindingId: credB.installationId,
      pairingId: credB.ownerDmBindingId!,
      installationId: credB.installationId!
    })
    const beforeResume = await s.sqlOutbox.snapshot(LARK_APP_ID)

    release.resolve()
    await forgetA
    const afterForgetA = await s.sqlOutbox.snapshot(LARK_APP_ID)
    const primaryAfterForgetA = await s.credStore.getApp(LARK_APP_ID)
    const sidecarAfterForgetA = existsSync(s.sidecarPath)

    const cleanup = Reflect.get(svc, 'appCleanup')
    if (!(cleanup instanceof LarkAppCleanup)) {
      throw new Error('missing cleanup owner')
    }
    await cleanup.disconnect(LARK_APP_ID, { deleteCredentials: false, binding: s.saved })
    const afterStaleNonDelete = await s.sqlOutbox.snapshot(LARK_APP_ID)

    console.log(
      'EVIDENCE_R4_G2C_REPLACEMENT_PROTECTION',
      JSON.stringify({
        oldInstId: s.saved.installationId,
        newInstId: credB.installationId,
        beforeResume,
        discardCalls: [...s.sqlOutbox.discardCalls],
        afterForgetA,
        afterStaleNonDelete,
        primaryBotIdAfter: primaryAfterForgetA?.botId ?? null,
        primaryInstIdAfter: primaryAfterForgetA?.installationId ?? null,
        sidecarAfterForgetA
      })
    )

    expect(s.sqlOutbox.discardCalls).toEqual([])
    expect(primaryAfterForgetA?.botId).toBe(s.botB.id)
    expect(primaryAfterForgetA?.installationId).toBe(credB.installationId)
    expect(sidecarAfterForgetA).toBe(true)
    expect(afterForgetA.owedOrdinary).toEqual(['d_ord_2c_botb'])
    expect(afterForgetA.owedOwner).toEqual(['d_own_2c_botb'])
    expect(afterStaleNonDelete.owedOrdinary).toEqual(['d_ord_2c_botb'])
    expect(afterStaleNonDelete.owedOwner).toEqual(['d_own_2c_botb'])
  })

  it('2D: reinstalling the same App ID cannot send stamped or unstamped old replies', async () => {
    const s = await setupEnv('2d_reinstall')
    await s.enqueueBoth({
      prefix: '2d_stamped',
      bindingId: s.saved.installationId,
      pairingId: s.saved.ownerDmBindingId!,
      installationId: s.saved.installationId!
    })
    await s.enqueueBoth({
      prefix: '2d_unstamped',
      bindingId: undefined,
      pairingId: s.saved.ownerDmBindingId!,
      installationId: s.saved.installationId!
    })

    const getAppSpy = vi
      .spyOn(s.credStore, 'getApp')
      .mockRejectedValueOnce(new Error('transient_first_read_failed'))
    const svc = s.makeSvc()
    await svc.start()
    getAppSpy.mockRestore()
    await svc.disconnectApp(LARK_APP_ID, { deleteCredentials: true })
    const residueAfterRemove = await s.sqlOutbox.snapshot(LARK_APP_ID)
    expect(residueAfterRemove.owedOrdinary).toHaveLength(0)
    expect(residueAfterRemove.owedOwner).toHaveLength(0)

    s.setBots([s.botB])
    s.server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_r4g2_reinstall_b',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReplacementG2'
    })
    await saveAndConnectLarkApp(
      svc,
      async (_id, updater) => {
        s.botB.larkApps = updater(s.botB).larkApps
      },
      {
        botId: s.botB.id,
        appId: LARK_APP_ID,
        appSecret: 'sec_r4g2_reinstall_b',
        region: 'lark',
        ownerOpenId: 'ou_owner_b'
      }
    )
    await s.server.waitForClient(LARK_APP_ID)
    await svc.bridge.drainReplies(LARK_APP_ID)

    const afterReinstallDrain = await s.sqlOutbox.snapshot(LARK_APP_ID)
    const sentTexts = s.server.ops
      .filter((op) => op.kind === 'send' || op.kind === 'reply')
      .map((op) => op.content ?? '')

    console.log(
      'EVIDENCE_R4_G2D_REINSTALL_AFTER_RESIDUE',
      JSON.stringify({
        residueAfterRemove,
        afterReinstallDrain,
        sentCount: sentTexts.length,
        sentStampedOrdinary: sentTexts.some((t) => t.includes('ordinary reply 2d_stamped')),
        sentStampedOwner: sentTexts.some((t) => t.includes('owner reply 2d_stamped')),
        sentUnstampedOwner: sentTexts.some((t) => t.includes('owner reply 2d_unstamped')),
        sentUnstampedOrdinary: sentTexts.some((t) => t.includes('ordinary reply 2d_unstamped'))
      })
    )

    expect(sentTexts.some((t) => t.includes('ordinary reply 2d_stamped'))).toBe(false)
    expect(sentTexts.some((t) => t.includes('owner reply 2d_stamped'))).toBe(false)
    expect(sentTexts.some((t) => t.includes('owner reply 2d_unstamped'))).toBe(false)
    expect(sentTexts).toHaveLength(0)
    expect(afterReinstallDrain.owedOrdinary).toEqual([])
    expect(afterReinstallDrain.owedOwner).toEqual([])
  })
})
