import { createHash } from 'node:crypto'
import { chmodSync } from 'node:fs'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import {
  BOT_OPEN_ID,
  LARK_APP_ID,
  makeScoutBot,
  MEMBER_OPEN_ID,
  OWNER_OPEN_ID
} from './owner-dm-regression.test-fixture'

function sidecarPathOf(credPath: string, appId: string): string {
  return `${credPath}.owner-${createHash('sha256').update(appId).digest('hex')}`
}

export async function seedLegacyOwnerDm(
  cleanups: (() => void | Promise<void>)[],
  name: string,
  firstUpgrade = false
) {
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    encryptString: (text) => Buffer.from(text),
    decryptString: (bytes) => bytes.toString()
  })
  const bot = makeScoutBot([
    { id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID },
    { id: OWNER_OPEN_ID, name: 'Owner as member', source: 'lark', workspaceId: LARK_APP_ID }
  ])
  bot.chatSessionId = HOME_CHAT_ID
  bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]
  let active: LarkHostService | null = null
  const h = createRealSeamHarness(bot, () => active?.repliesFilled())
  cleanups.push(() => h.close(), h.installChatHost())
  const selected = testOrcaSessionId('00000931')
  h.addOwnerChat(selected)

  const server = new FakeLarkServer()
  server.registerApp({
    appId: LARK_APP_ID,
    appSecret: `sec_g3_${name}`,
    botOpenId: BOT_OPEN_ID,
    botName: 'ReproScout'
  })
  await server.start()
  cleanups.push(() => server.close())

  const credPath = join(h.dir, 'apps.enc')
  const statePath = join(h.dir, 'lark-state.json')
  const credStore = new LarkCredentialStore(credPath)
  await credStore.saveApp({
    appId: LARK_APP_ID,
    appSecret: `sec_g3_${name}`,
    region: 'lark',
    botId: bot.id,
    ownerOpenId: OWNER_OPEN_ID,
    botOpenId: BOT_OPEN_ID,
    botName: 'ReproScout'
  })
  const makeSvc = (storeOverride?: LarkCredentialStore) =>
    new LarkHostService({
      userDataPath: h.dir,
      getBots: () => [bot],
      seam: () => h.seam,
      host: () => h.host,
      ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
      credentialStore: storeOverride ?? new LarkCredentialStore(credPath),
      stateStore: new LarkStateStore(statePath),
      replyJournal: () => h.replyJournal,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      connectRetryBaseMs: 25,
      now: h.getNow
    })

  let fullSaved = (await credStore.getApp(LARK_APP_ID))!
  if (!firstUpgrade) {
    const initialSvc = makeSvc(credStore)
    active = initialSvc
    await initialSvc.start()
    await server.waitForClient(LARK_APP_ID)
    await initialSvc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    fullSaved = (await credStore.getApp(LARK_APP_ID))!
    await vi.waitFor(() =>
      expect(initialSvc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
    )
    initialSvc.stop()
    await vi.waitFor(() =>
      expect(initialSvc.wsManager.getConnectionState(LARK_APP_ID)).toBe('disconnected')
    )
  }
  server.connectCounts.clear()

  // Simulate legacy binary rewriting apps.enc without ownerDm* fields
  await credStore.overwriteWithApp({
    ...fullSaved,
    ownerDmBindingId: undefined,
    ownerDmSelection: undefined,
    ownerDmRevision: undefined
  })
  const strippedPrimary = (await credStore.getApp(LARK_APP_ID))!
  const sidecarPath = sidecarPathOf(credPath, LARK_APP_ID)

  cleanups.push(() => {
    try {
      chmodSync(sidecarPath, 0o600)
    } catch {}
    active?.stop()
  })

  return {
    bot,
    selected,
    h,
    server,
    credPath,
    statePath,
    credStore,
    sidecarPath,
    fullSaved,
    strippedPrimary,
    makeSvc: (storeOverride?: LarkCredentialStore) => {
      const svc = makeSvc(storeOverride)
      active = svc
      return svc
    }
  }
}
