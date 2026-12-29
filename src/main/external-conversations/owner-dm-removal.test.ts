import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { makeTestBot } from '../bots/core/bot.test-fixture'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { saveAndConnectLarkApp } from '../lark/lark-setup-service'
import { LarkStateStore } from '../lark/lark-state-store'
import { runtimeLarkOwnerDmChats } from '../runtime/integrations/lark-owner-dm-chats'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import { createRealSeamHarness, HOME_CHAT_ID } from './local-dm-own-chats.test-fixture'
import {
  BOT_OPEN_ID,
  FOLDER_ID,
  LARK_APP_ID,
  makeScoutBot,
  OWNER_OPEN_ID,
  ownerDmRegressionContext
} from './owner-dm-regression.test-fixture'

function sidecarPathOf(credPath: string, appId: string): string {
  return `${credPath}.owner-${createHash('sha256').update(appId).digest('hex')}`
}

describe('PR #86252 Review 3 Group 1: delayed forgetBot vs replacement bot / new installation', () => {
  const { cleanups } = ownerDmRegressionContext()

  async function bootBotA(name: string, withDiscardHook = false) {
    const botA = makeScoutBot()
    botA.id = 'bot-old-a'
    botA.chatSessionId = HOME_CHAT_ID
    botA.larkApps = [{ appId: LARK_APP_ID, region: 'lark', ownerOpenId: OWNER_OPEN_ID }]

    const botB: Bot = makeTestBot({
      id: 'bot-new-b',
      name: 'ReplacementBot',
      folderWorkspaceId: FOLDER_ID,
      members: [],
      larkApps: []
    })
    botB.chatSessionId = HOME_CHAT_ID

    let activeBots: Bot[] = [botA]
    let activeSvc: LarkHostService | null = null
    const h = createRealSeamHarness(botA, () => activeSvc?.repliesFilled())
    cleanups.push(() => h.close(), h.installChatHost())
    const selectedB = testOrcaSessionId('00000912')
    h.addOwnerChat(selectedB)

    let discardEntered: PromiseWithResolvers<string> | null = null
    let discardRelease: PromiseWithResolvers<void> | null = null
    const replyJournal = withDiscardHook
      ? {
          ...h.replyJournal,
          discardAccount: async (account: string) => {
            if (account === `lark-owner-dm:${LARK_APP_ID}` && discardEntered && discardRelease) {
              discardEntered.resolve(account)
              await discardRelease.promise
            }
            return true
          }
        }
      : h.replyJournal

    const server = new FakeLarkServer()
    server.registerApp({
      appId: LARK_APP_ID,
      appSecret: `sec_a_${name}`,
      botOpenId: BOT_OPEN_ID,
      botName: 'OldScout'
    })
    await server.start()
    cleanups.push(() => server.close())

    const credPath = join(h.dir, 'apps.enc')
    const statePath = join(h.dir, 'lark-state.json')
    const credStore = new LarkCredentialStore(credPath)
    await credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: `sec_a_${name}`,
      region: 'lark',
      botId: botA.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'OldScout'
    })
    const makeSvc = () =>
      new LarkHostService({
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
        credentialStore: new LarkCredentialStore(credPath),
        stateStore: new LarkStateStore(statePath),
        replyJournal: () => replyJournal,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        connectRetryBaseMs: 30,
        now: h.getNow
      })
    const svc = makeSvc()
    activeSvc = svc
    cleanups.push(() => activeSvc?.stop())
    await svc.start()
    await server.waitForClient(LARK_APP_ID)
    await svc.ownerDmSettings(botA.id, LARK_APP_ID, { mode: 'home' })
    const credAAfterSetup = (await svc.credentialStore.getApp(LARK_APP_ID))!

    return {
      botA,
      botB,
      selectedB,
      h,
      server,
      credPath,
      credStore,
      svc,
      makeSvc,
      credA: credAAfterSetup,
      setBots: (next: Bot[]) => {
        activeBots = next
      },
      setDiscardGate: (
        entered: PromiseWithResolvers<string> | null,
        release: PromiseWithResolvers<void> | null
      ) => {
        discardEntered = entered
        discardRelease = release
      },
      setActiveSvc: (next: LarkHostService) => {
        activeSvc = next
      }
    }
  }

  it('1A: delayed forgetBot(botA) between getAppsForBot snapshot and disconnectApp preserves replacement credentials and connection through restart', async () => {
    const s = await bootBotA('gap_snapshot')
    const sidecar = sidecarPathOf(s.credPath, LARK_APP_ID)

    s.setBots([s.botB])

    const enteredGap = Promise.withResolvers<void>()
    const releaseGap = Promise.withResolvers<void>()
    const origGetAppsForBot = s.svc.credentialStore.getAppsForBot.bind(s.svc.credentialStore)
    const gapSpy = vi
      .spyOn(s.svc.credentialStore, 'getAppsForBot')
      .mockImplementationOnce(async (botId) => {
        const rows = await origGetAppsForBot(botId)
        enteredGap.resolve()
        await releaseGap.promise
        return rows
      })

    const forgetPromise = s.svc.forgetBot(s.botA.id)
    await enteredGap.promise
    gapSpy.mockRestore()

    s.server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_b_replacement',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReplacementBot'
    })
    await saveAndConnectLarkApp(
      s.svc,
      async (_botId, updater) => {
        s.botB.larkApps = updater(s.botB).larkApps
      },
      {
        botId: s.botB.id,
        appId: LARK_APP_ID,
        appSecret: 'sec_b_replacement',
        region: 'lark',
        ownerOpenId: 'ou_owner_b'
      }
    )
    await s.server.waitForClient(LARK_APP_ID)
    await s.svc.ownerDmSettings(s.botB.id, LARK_APP_ID, { mode: 'home' })

    const diskBeforeResume = (await s.credStore.getApp(LARK_APP_ID))!
    const sidecarBeforeResume = await new LarkCredentialStore(sidecar).getApp(LARK_APP_ID)
    const clientBeforeResume = s.svc.getRestClient(LARK_APP_ID) !== null
    const wsBeforeResume = s.svc.wsManager.getConnectionState(LARK_APP_ID)

    releaseGap.resolve()
    const forgottenIds = await forgetPromise

    const diskAfterResume = await s.credStore.getApp(LARK_APP_ID)
    const sidecarExistsAfterResume = existsSync(sidecar)
    const clientAfterResume = s.svc.getRestClient(LARK_APP_ID) !== null
    const wsAfterResume = s.svc.wsManager.getConnectionState(LARK_APP_ID)
    const botBStillReferencesApp = Boolean(s.botB.larkApps?.some((e) => e.appId === LARK_APP_ID))

    s.svc.stop()
    const restarted = s.makeSvc()
    s.setActiveSvc(restarted)
    await restarted.start()
    const diskAfterRestart = await s.credStore.getApp(LARK_APP_ID)
    const clientAfterRestart = restarted.getRestClient(LARK_APP_ID) !== null
    await vi.waitFor(() =>
      expect(restarted.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
    )
    const wsAfterRestart = restarted.wsManager.getConnectionState(LARK_APP_ID)

    console.log(
      'EVIDENCE_R3_G1A_SNAPSHOT_GAP',
      JSON.stringify({
        botAInstallationId: s.credA.installationId,
        beforeResume: {
          botId: diskBeforeResume.botId,
          installationId: diskBeforeResume.installationId,
          installationIdChanged: diskBeforeResume.installationId !== s.credA.installationId,
          ownerOpenId: diskBeforeResume.ownerOpenId,
          sidecarBotId: sidecarBeforeResume?.botId ?? null,
          sidecarInstallationId: sidecarBeforeResume?.installationId ?? null,
          clientBeforeResume,
          wsBeforeResume
        },
        afterResume: {
          forgottenIds,
          diskAfterResume,
          sidecarExistsAfterResume,
          clientAfterResume,
          wsAfterResume,
          botBStillReferencesApp
        },
        afterRestart: {
          diskAfterRestart,
          clientAfterRestart,
          wsAfterRestart
        }
      })
    )

    expect(diskBeforeResume.botId).toBe(s.botB.id)
    expect(diskBeforeResume.installationId).not.toBe(s.credA.installationId)
    expect(sidecarBeforeResume?.botId).toBe(s.botB.id)
    expect(clientBeforeResume).toBe(true)
    expect(wsBeforeResume).toBe('connected')

    expect(forgottenIds).toEqual([LARK_APP_ID])
    expect(diskAfterResume).toEqual(diskBeforeResume)
    expect(sidecarExistsAfterResume).toBe(true)
    expect(clientAfterResume).toBe(true)
    expect(wsAfterResume).toBe('connected')
    expect(botBStillReferencesApp).toBe(true)
    expect(diskAfterRestart).toEqual(diskBeforeResume)
    expect(clientAfterRestart).toBe(true)
    expect(wsAfterRestart).toBe('connected')
  })

  it('1B: delayed disconnectApp inside metadataQueues (awaiting discardAccount) holds credential writes until old installation cleanup completes', async () => {
    const s = await bootBotA('gap_discard', true)
    const sidecar = sidecarPathOf(s.credPath, LARK_APP_ID)
    s.setBots([s.botB])

    const discardEntered = Promise.withResolvers<string>()
    const discardRelease = Promise.withResolvers<void>()
    s.setDiscardGate(discardEntered, discardRelease)

    const forgetPromise = s.svc.forgetBot(s.botA.id)
    const pausedAccount = await discardEntered.promise

    s.server.registerApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_b_outside_queue',
      botOpenId: BOT_OPEN_ID,
      botName: 'ReplacementBot'
    })
    const botBSetupPromise = saveAndConnectLarkApp(
      s.svc,
      async (_botId, updater) => {
        s.botB.larkApps = updater(s.botB).larkApps
      },
      {
        botId: s.botB.id,
        appId: LARK_APP_ID,
        appSecret: 'sec_b_outside_queue',
        region: 'lark',
        ownerOpenId: 'ou_owner_b'
      }
    )

    await new Promise<void>((resolve) => setImmediate(resolve))
    discardRelease.resolve()
    const [forgottenIds, setupRes] = await Promise.all([forgetPromise, botBSetupPromise])

    const diskAfter = await s.credStore.getApp(LARK_APP_ID)
    const sidecarExistsAfter = existsSync(sidecar)
    const clientAfter = s.svc.getRestClient(LARK_APP_ID) !== null
    await vi.waitFor(() =>
      expect(s.svc.wsManager.getConnectionState(LARK_APP_ID)).toBe('connected')
    )
    const wsAfter = s.svc.wsManager.getConnectionState(LARK_APP_ID)

    console.log(
      'EVIDENCE_R3_G1B_DISCARD_QUEUE_GAP',
      JSON.stringify({
        pausedAccount,
        botAInstallationId: s.credA.installationId,
        savedBotB: {
          botId: diskAfter?.botId,
          installationId: diskAfter?.installationId,
          installationIdChanged: diskAfter?.installationId !== s.credA.installationId
        },
        forgottenIds,
        setupStatus: setupRes.status,
        diskAfter,
        sidecarExistsAfter,
        clientAfter,
        wsAfter,
        botBStillReferencesApp: Boolean(s.botB.larkApps?.some((e) => e.appId === LARK_APP_ID))
      })
    )

    expect(diskAfter?.botId).toBe(s.botB.id)
    expect(diskAfter?.installationId).not.toBe(s.credA.installationId)
    expect(diskAfter).not.toBeNull()
    expect(sidecarExistsAfter).toBe(true)
    expect(clientAfter).toBe(true)
    expect(wsAfter).toBe('connected')
  })

  it('1C: same-bot fresh installationId saved during forgetBot gap survives delayed cleanup', async () => {
    const s = await bootBotA('gap_samebot_newinst')
    const sidecar = sidecarPathOf(s.credPath, LARK_APP_ID)
    const enteredGap = Promise.withResolvers<void>()
    const releaseGap = Promise.withResolvers<void>()
    const origGetAppsForBot = s.svc.credentialStore.getAppsForBot.bind(s.svc.credentialStore)
    vi.spyOn(s.svc.credentialStore, 'getAppsForBot').mockImplementationOnce(async (botId) => {
      const rows = await origGetAppsForBot(botId)
      enteredGap.resolve()
      await releaseGap.promise
      return rows
    })

    const forgetPromise = s.svc.forgetBot(s.botA.id)
    await enteredGap.promise

    const newInstCred = await s.credStore.saveApp({
      appId: LARK_APP_ID,
      appSecret: 'sec_a_reinstalled',
      region: 'lark',
      botId: s.botA.id,
      ownerOpenId: OWNER_OPEN_ID,
      botOpenId: BOT_OPEN_ID,
      botName: 'OldScout'
    })
    releaseGap.resolve()
    await forgetPromise

    const diskAfter = await s.credStore.getApp(LARK_APP_ID)
    console.log(
      'EVIDENCE_R3_G1C_NEW_INSTALLATION',
      JSON.stringify({
        oldInstallationId: s.credA.installationId,
        newInstallationId: newInstCred.installationId,
        installationIdChanged: newInstCred.installationId !== s.credA.installationId,
        diskAfter,
        sidecarExistsAfter: existsSync(sidecar)
      })
    )

    expect(newInstCred.installationId).not.toBe(s.credA.installationId)
    expect(diskAfter).toEqual(newInstCred)
    expect(existsSync(sidecar)).toBe(true)
  })

  it('removes records that still belong to the original installation', async () => {
    const s = await bootBotA('cleanup_control')
    const sidecar = sidecarPathOf(s.credPath, LARK_APP_ID)
    expect(existsSync(sidecar)).toBe(true)
    await s.svc.forgetBot(s.botA.id)
    expect(await s.credStore.getApp(LARK_APP_ID)).toBeNull()
    expect(existsSync(sidecar)).toBe(false)
    expect(s.svc.getRestClient(LARK_APP_ID)).toBeNull()
  })
})
