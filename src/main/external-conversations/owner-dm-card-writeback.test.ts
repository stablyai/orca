import type { LarkPendingPrompt } from '../lark/lark-router-types'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { larkOwnerDmContainer } from '../lark/lark-owner-dm-key'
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
  OWNER_OPEN_ID,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

describe('Lark post-approval card publication', () => {
  const { cleanups } = ownerDmRegressionContext()

  async function bootPaired(opts: {
    name: string
    sendErrors?: { httpStatus: number; code: number; msg: string }[]
    readOwedHook?: (account: string) => Promise<void>
  }) {
    const bot = makeScoutBot([
      { id: MEMBER_OPEN_ID, name: 'Member', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    bot.chatSessionId = HOME_CHAT_ID
    bot.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]

    let active: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => active?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selected = testOrcaSessionId('00000997')
    h.addOwnerChat(selected)

    const journal = opts.readOwedHook
      ? {
          ...h.replyJournal,
          readOwed: async (account: string, after: string | null, limit: number) => {
            await opts.readOwedHook!(account)
            return h.replyJournal.readOwed(account, after, limit)
          }
        }
      : h.replyJournal

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: `sec_r4ab_${opts.name}`,
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout',
      ...(opts.sendErrors ? { sendErrors: opts.sendErrors.map((e) => ({ ...e })) } : {})
    })
    await server.start()
    cleanups.push(() => server.close())

    const credPath = join(h.dir, 'apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    const credStore = new LarkCredentialStore(credPath)
    await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: `sec_r4ab_${opts.name}`,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: OWNER_OPEN_ID,
      ownerName: 'SyntheticOwner',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReproScout'
    })

    const svc = new LarkHostService({
      userDataPath: h.dir,
      getBots: () => [bot],
      seam: () => h.seam,
      host: () => h.host,
      ownerDmChats: runtimeLarkOwnerDmChats(h.ownerDmRuntime),
      credentialStore: credStore,
      stateStore: new LarkStateStore(statePath),
      replyJournal: () => journal,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      outboxRetryBaseMs: 25,
      now: h.getNow
    })
    active = svc
    cleanups.push(async () => {
      await svc.stateStore.flush().catch(() => {})
      svc.stop()
    })
    await svc.start()
    await server.waitForClient(LARK_APP_ID)
    await svc.ownerDmSettings(bot.id, LARK_APP_ID, { mode: 'session', sessionId: selected })
    await vi.waitFor(() => expect(svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected'))
    const liveCred = (await credStore.getApp(LARK_APP_ID))!
    const ownerExtId = larkConversationExternalId(
      LARK_APP_ID,
      larkOwnerDmContainer({
        pairingId: liveCred.ownerDmBindingId ?? liveCred.installationId!,
        installationId: liveCred.installationId!,
        ownerOpenId: OWNER_OPEN_ID,
        chatId: 'oc_ab_owner',
        sessionId: selected
      })
    )
    return { bot, selected, h, server, credStore, svc, liveCred, ownerExtId }
  }

  it.each([
    'normal',
    'unpair',
    'rebind',
    're-pair',
    'switch-target',
    'independent-unpair',
    'late-unpair'
  ])('retains the committed approval and fences only its card writeback: %s', async (mode) => {
    const s = await bootPaired({ name: mode })
    const prompt: LarkPendingPrompt = {
      appId: LARK_APP_ID,
      externalId: mode === 'independent-unpair' ? `${LARK_APP_ID}:oc_independent` : s.ownerExtId,
      promptId: 'synthetic_committed_approval',
      kind: 'approval',
      title: 'Synthetic approval',
      openMessageId: 'om_committed_card',
      isGroup: false,
      options: [{ id: 'allow', label: 'Allow' }]
    }
    const committed = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let approvalCommits = 0
    vi.spyOn(s.h.seam, 'answer').mockImplementation(async () => {
      approvalCommits += 1
      committed.resolve()
      await resume.promise
      return { outcome: 'accepted' as const }
    })
    const patchEntered = Promise.withResolvers<void>()
    const patchResume = Promise.withResolvers<void>()
    const patchDone = Promise.withResolvers<void>()
    const client = s.svc.getRestClient(LARK_APP_ID)!
    const patch = client.patchCardMessage.bind(client)
    vi.spyOn(client, 'patchCardMessage').mockImplementation(async (...args) => {
      patchEntered.resolve()
      if (mode === 'late-unpair') {
        await patchResume.promise
      }
      try {
        await patch(...args)
      } finally {
        patchDone.resolve()
      }
    })
    const answer = () =>
      s.svc.bridge.answerPrompt(prompt, 'allow', OWNER_OPEN_ID, { role: 'owner' })
    const answering = answer()
    await committed.promise
    expect(approvalCommits).toBe(1)
    expect(await answer()).toBe(false)
    if (mode === 'unpair' || mode === 'independent-unpair' || mode === 're-pair') {
      await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
    }
    if (mode === 're-pair') {
      await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: OWNER_OPEN_ID })
    }
    if (mode === 'rebind') {
      await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: 'ou_new_owner' })
    }
    if (mode === 'switch-target') {
      await s.svc.ownerDmSettings(s.bot.id, LARK_APP_ID, { mode: 'home' })
    }
    resume.resolve()
    expect(await answering).toBe(true)
    if (mode === 'late-unpair') {
      await patchEntered.promise
      await s.svc.updateAppMetadata(LARK_APP_ID, { ownerOpenId: undefined })
      patchResume.resolve()
    }
    await patchDone.promise
    expect(approvalCommits).toBe(1)
    const patches = s.server.ops.filter(
      (op) => op.kind === 'patch' && op.messageId === prompt.openMessageId
    )
    expect(patches).toHaveLength(mode === 'normal' || mode === 'switch-target' ? 1 : 0)
    expect(s.server.ops.filter((op) => op.kind === 'send')).toHaveLength(0)
  })
})
