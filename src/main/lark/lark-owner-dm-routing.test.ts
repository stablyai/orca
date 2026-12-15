// A run that explicitly sends its result to Feishu: the result path posts it once through the bot's
// one valid app, and that run's own DM turn is not mirrored a second time through another app.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import type {
  ExternalConversationLink,
  ExternalConversationOpener
} from '../../shared/connectors/external-conversation-link'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import { runtimeFeishuResult } from '../bots/bot-run-result-feishu'
import type { BotRunDeliveryDependencies } from '../bots/bot-run-results'
import { deliverBotRunResult } from '../bots/bot-run-results'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { deliverLarkMirrorTurn } from './lark-mirror'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'
const BOT_ID = 'bot-scout'
const OWNER_OPEN_ID = 'ou_owner_ada'
const OWNER_B = 'ou_owner_bea'
const OWNER_DM = 'oc_dm_ada'
const OWNER_DM_B = 'oc_dm_bea'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

function makeFakeSeam() {
  const links = new Map<string, ExternalConversationLink>()
  const listeners = new Set<ConversationWatchListener>()
  const starts: { externalId: string }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods the host reads.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) => {
      const link = links.get(key.externalId)
      return link ? { worktreeId: 'folder:scout', sessionId: link.sessionId } : null
    },
    linkForSession: (sessionId: string) =>
      [...links.values()].find((link) => link.sessionId === sessionId),
    start: async (_host: unknown, key: { externalId: string }) => {
      starts.push({ externalId: key.externalId })
      links.set(
        key.externalId,
        dmLink(key.externalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
      )
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async () => ({ outcome: 'accepted' as const }),
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  return {
    seam,
    links,
    starts,
    /** Hand a turn end to whatever the bridge registered, as the seam does. */
    emit: (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
  }
}

function dmLink(externalId: string, opener: ExternalConversationOpener): ExternalConversationLink {
  return {
    source: 'lark',
    externalId,
    sessionId: `sess_${externalId}`,
    agent: 'claude',
    paneKey: chatPaneKey(`sess_${externalId}`),
    bot: { kind: 'bot-chat', botId: BOT_ID },
    opener,
    createdAt: 1
  }
}

describe('a run whose result is explicitly sent to Feishu', () => {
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

  /** One bot bound to apps A and B, each with its own paired owner and DM (by default different people). */
  async function createHarness(
    options: { sameOwner?: boolean; preferred?: string; ownerChatId?: string } = {}
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-run-routing-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    server.registerApp({
      appId: APP_B,
      appSecret: 'sec_scout_2',
      botOpenId: 'ou_bot_scout_two',
      botName: 'Scout Two'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({
        id: BOT_ID,
        name: 'Scout',
        larkApps: [
          { appId: APP, region: 'lark' },
          { appId: APP_B, region: 'lark' }
        ],
        ...(options.preferred ? { preferredLarkAppId: options.preferred } : {})
      })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeFakeSeam()
    await credStore.saveApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: BOT_ID,
      ownerOpenId: OWNER_OPEN_ID,
      ...(options.ownerChatId ? { ownerChatId: options.ownerChatId } : {}),
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await credStore.saveApp({
      appId: APP_B,
      appSecret: 'sec_scout_2',
      region: 'lark',
      botId: BOT_ID,
      ownerOpenId: options.sameOwner ? OWNER_OPEN_ID : OWNER_B,
      ownerChatId: OWNER_DM_B,
      botOpenId: 'ou_bot_scout_two',
      botName: 'Scout Two'
    })
    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      credentialStore: credStore,
      stateStore,
      isEnabled: () => true,
      domainOverride: server.baseUrl,
      now: () => 1_700_000_000_000,
      connectRetryBaseMs: 20,
      outboxRetryBaseMs: 20
    })
    services.push(service)
    await service.start()
    await server.waitForClient(APP)

    /** The turn end the DM mirror would receive for this run. */
    const deliverMirror = async (input: {
      appId: string
      externalId: string
      sessionId: string
      text: string
      mirror?: true | 'run-posts-feishu'
    }): Promise<void> => {
      await deliverLarkMirrorTurn(
        {
          stateStore,
          getBotNameForApp: () => 'Scout',
          seam: () => fake.seam,
          getOwnerOpenId: (appId) => (appId === APP ? OWNER_OPEN_ID : OWNER_B)
        },
        new Set(),
        service.getRestClient(input.appId),
        {
          kind: 'turn-ended',
          conversation: { source: 'lark', externalId: input.externalId },
          worktreeId: 'folder:scout',
          paneKey: chatPaneKey(input.sessionId),
          turnId: 1_700_000_000_000,
          stopReason: 'success',
          at: 1_700_000_009_000,
          mirror: input.mirror ?? true,
          lastAssistantMessage: input.text
        }
      )
    }

    const deliverRun = async (input: {
      runId: string
      sessionId: string
      text: string
      preferredResult?: true
      runsInOwnerDm?: boolean
    }) => {
      const notes: string[] = []
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the delivery reads only these deps.
      const deps = {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult reads only runtime.larkHost.
        ...runtimeFeishuResult({ larkHost: service } as unknown as OrcaRuntimeService),
        noteToRun: async (_sessionId: string, _noteId: string, text: string) => {
          notes.push(text)
        },
        // Only an unmarked run reads this; a marked one posts through the result path alone.
        runsInOwnerDm: () => input.runsInOwnerDm === true
      } as unknown as BotRunDeliveryDependencies
      const completion = await deliverBotRunResult(deps, {
        automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
        run: { id: input.runId, trigger: 'scheduled' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads id, name, agent and larkApps.
        bot: bots[0] as unknown as Bot,
        target: { runsIn: 'chat', resultsTo: 'feishu', letBotReact: false },
        sessionId: input.sessionId,
        ended: { outcome: 'success', message: input.text },
        ...(input.preferredResult ? { feishuResultTarget: true as const } : {})
      })
      return { completion, notes }
    }

    return { server, service, bots, credStore, fake, deliverMirror, deliverRun }
  }

  const sends = (server: FakeLarkServer) => server.ops.filter((op) => op.kind === 'send')

  it('posts through the preferred app only, and the DM turn of another app is not mirrored', async () => {
    const { server, credStore, fake, deliverMirror, deliverRun } = await createHarness({
      preferred: APP_B,
      ownerChatId: OWNER_DM
    })
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    const runSession = `sess_${dmExternalId}`
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    // The run happens in app A's owner DM; the result target was recorded when it started.
    await deliverMirror({
      appId: APP,
      externalId: dmExternalId,
      sessionId: runSession,
      text: 'Owner message: one card only.',
      mirror: 'run-posts-feishu'
    })
    const { completion, notes } = await deliverRun({
      runId: 'run-1',
      sessionId: runSession,
      text: 'Owner message: one card only.',
      preferredResult: true
    })
    expect(completion.error).toBeUndefined()
    expect(notes).toEqual([])
    expect(sends(server)).toHaveLength(1)
    expect(sends(server)[0]!.targetId).toBe(OWNER_DM_B)
    // The app A credential is untouched: no chat learned from a post it never made.
    expect((await credStore.getApp(APP))?.ownerChatId).toBe(OWNER_DM)
  })

  it('sends one result when the same person paired both apps', async () => {
    const { server, credStore, fake, deliverMirror, deliverRun } = await createHarness({
      sameOwner: true,
      preferred: APP_B
    })
    await credStore.saveApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: BOT_ID,
      ownerOpenId: OWNER_OPEN_ID,
      ownerChatId: OWNER_DM,
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    const runSession = `sess_${dmExternalId}`
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    await deliverMirror({
      appId: APP,
      externalId: dmExternalId,
      sessionId: runSession,
      text: 'Owner message: same owner, one card.',
      mirror: 'run-posts-feishu'
    })
    await deliverRun({
      runId: 'run-2',
      sessionId: runSession,
      text: 'Owner message: same owner, one card.',
      preferredResult: true
    })
    expect(sends(server)).toHaveLength(1)
    expect(sends(server)[0]!.targetId).toBe(OWNER_DM_B)
  })

  it('posts once when the run’s own chat is the preferred app’s DM', async () => {
    // The mirror leaves this turn alone, so the result path must not skip it too.
    const { server, credStore, fake, deliverMirror, deliverRun } = await createHarness({
      preferred: APP,
      ownerChatId: OWNER_DM
    })
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    const runSession = `sess_${dmExternalId}`
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    await deliverMirror({
      appId: APP,
      externalId: dmExternalId,
      sessionId: runSession,
      text: 'Owner message: same app, one card.',
      mirror: 'run-posts-feishu'
    })
    const { completion } = await deliverRun({
      runId: 'run-3',
      sessionId: runSession,
      text: 'Owner message: same app, one card.',
      preferredResult: true
    })
    expect(completion.error).toBeUndefined()
    expect((await credStore.getApp(APP))?.ownerChatId).toBe(OWNER_DM)
    expect(sends(server)).toHaveLength(1)
    expect(sends(server)[0]!.targetId).toBe(OWNER_DM)
  })

  it('sends nothing and notes why when the preferred app is gone, without a mirror fallback', async () => {
    const { server, fake, bots, deliverMirror, deliverRun } = await createHarness({
      preferred: APP_B
    })
    bots[0]!.larkApps = [{ appId: APP, region: 'lark' }]
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    const runSession = `sess_${dmExternalId}`
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    await deliverMirror({
      appId: APP,
      externalId: dmExternalId,
      sessionId: runSession,
      text: 'Owner message: stale app.',
      mirror: 'run-posts-feishu'
    })
    const { completion, notes } = await deliverRun({
      runId: 'run-4',
      sessionId: runSession,
      text: 'Owner message: stale app.',
      preferredResult: true
    })
    expect(completion.error).toContain(`(${APP_B})`)
    expect(notes.join('\n')).toContain(`(${APP_B})`)
    expect(sends(server)).toHaveLength(0)
  })

  it('sends nothing when several apps are bound and none is preferred', async () => {
    const { server, fake, deliverMirror, deliverRun } = await createHarness()
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    const runSession = `sess_${dmExternalId}`
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    await deliverMirror({
      appId: APP,
      externalId: dmExternalId,
      sessionId: runSession,
      text: 'Owner message: no preference.',
      mirror: 'run-posts-feishu'
    })
    const { completion, notes } = await deliverRun({
      runId: 'run-5',
      sessionId: runSession,
      text: 'Owner message: no preference.',
      preferredResult: true
    })
    expect(completion.error).toContain('more than one Feishu / Lark app')
    expect(notes.join('\n')).toContain('preferred')
    expect(sends(server)).toHaveLength(0)
  })

  it('leaves a pending reply in app A open, and puts nothing in A’s DM for the run', async () => {
    // The F1 shape: a suppressed end event still carries the turn's text, while app A holds a turn
    // slot from an inbound DM that has not been answered yet. It must not be delivered through A.
    const { server, fake, deliverRun } = await createHarness({
      preferred: APP_B,
      ownerChatId: OWNER_DM
    })
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    // An owner DM from Ada opens the bridge's turn slot for app A.
    await server.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_pending_1',
        chat_id: OWNER_DM,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check the deploy' })
      }
    })
    await vi.waitFor(() => expect(fake.starts.length).toBeGreaterThan(0))
    const runText = 'Owner message: 12 checks passed.'
    const runCards = () => sends(server).filter((op) => op.content?.includes(runText))

    // The run's end, as `endMirroredTurn` releases it: carrying the answer, tagged not to be mirrored.
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: chatPaneKey(`sess_${dmExternalId}`),
      turnId: 1_700_000_020_000,
      stopReason: 'success',
      at: 1_700_000_021_000,
      origin: 'local',
      mirror: 'run-posts-feishu',
      lastAssistantMessage: runText
    })
    await new Promise((resolve) => setImmediate(resolve))
    // A's open slot does not turn the run's text into a reply there.
    expect(runCards()).toHaveLength(0)

    const { completion } = await deliverRun({
      runId: 'run-7',
      sessionId: `sess_${dmExternalId}`,
      text: runText,
      preferredResult: true
    })
    expect(completion.error).toBeUndefined()
    // Exactly one card with the run's result: app B's DM. A's open slot got none of it.
    const cards = runCards()
    expect(cards).toHaveLength(1)
    expect(cards[0]!.targetId).toBe(OWNER_DM_B)

    // An ordinary unasked A turn still answers in A: only the run's own end was kept out of the mirror.
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: chatPaneKey(`sess_${dmExternalId}`),
      turnId: 1_700_000_024_000,
      stopReason: 'success',
      at: 1_700_000_025_000,
      origin: 'local',
      mirror: true,
      lastAssistantMessage: 'Owner message: here is the status.'
    })
    await vi.waitFor(() =>
      expect(
        sends(server).filter(
          (op) => op.targetId === OWNER_DM && op.content?.includes('here is the status')
        )
      ).toHaveLength(1)
    )
  })

  it('sends nothing to either app when the run’s target is gone, even with A’s turn open', async () => {
    const { server, fake, bots, deliverRun } = await createHarness({ preferred: APP_B })
    bots[0]!.larkApps = [{ appId: APP, region: 'lark' }]
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    await server.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_pending_2',
        chat_id: OWNER_DM,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check the deploy' })
      }
    })
    await vi.waitFor(() => expect(fake.starts.length).toBeGreaterThan(0))
    const runText = 'Owner message: stale target.'
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: chatPaneKey(`sess_${dmExternalId}`),
      turnId: 1_700_000_022_000,
      stopReason: 'success',
      at: 1_700_000_023_000,
      origin: 'local',
      mirror: 'run-posts-feishu',
      lastAssistantMessage: runText
    })
    await new Promise((resolve) => setImmediate(resolve))
    const { completion } = await deliverRun({
      runId: 'run-8',
      sessionId: `sess_${dmExternalId}`,
      text: runText,
      preferredResult: true
    })
    expect(completion.error).toContain(`(${APP_B})`)
    // Nothing anywhere carries the result: not the removed app's DM, not the other app's.
    expect(sends(server).filter((op) => op.content?.includes(runText))).toHaveLength(0)
  })

  it('still puts nothing in A when its DM was rebound before the run end arrived', async () => {
    const { server, fake, deliverRun } = await createHarness({ preferred: APP_B })
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    await server.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_pending_3',
        chat_id: OWNER_DM,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'check the deploy' })
      }
    })
    await vi.waitFor(() => expect(fake.starts.length).toBeGreaterThan(0))
    // The DM is rebound to another chat while the run's end waits to be released.
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    const runText = 'Owner message: after the rebind.'
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: dmExternalId },
      worktreeId: 'folder:scout',
      paneKey: chatPaneKey('sess_somewhere_else'),
      turnId: 1_700_000_026_000,
      stopReason: 'success',
      at: 1_700_000_027_000,
      origin: 'local',
      mirror: 'run-posts-feishu',
      lastAssistantMessage: runText
    })
    const { completion } = await deliverRun({
      runId: 'run-9',
      sessionId: 'sess_somewhere_else',
      text: runText,
      preferredResult: true
    })
    expect(completion.error).toBeUndefined()
    const cards = sends(server).filter((op) => op.content?.includes(runText))
    expect(cards).toHaveLength(1)
    expect(cards[0]!.targetId).toBe(OWNER_DM_B)
  })

  it('still mirrors a turn whose run did not choose Feishu for its result', async () => {
    const { server, fake, deliverMirror } = await createHarness({ preferred: APP_B })
    const dmExternalId = larkConversationExternalId(APP, OWNER_DM)
    const runSession = `sess_${dmExternalId}`
    fake.links.set(
      dmExternalId,
      dmLink(dmExternalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID })
    )
    await deliverMirror({
      appId: APP,
      externalId: dmExternalId,
      sessionId: runSession,
      text: 'Owner message: ordinary turn.'
    })
    expect(sends(server).map((op) => op.targetId)).toEqual([OWNER_DM])
  })

  it('keeps a run without the record on the old same-DM skip', async () => {
    const { server, deliverRun } = await createHarness({ preferred: APP, ownerChatId: OWNER_DM })
    const { completion } = await deliverRun({
      runId: 'run-6',
      sessionId: 'chat-owner-dm',
      text: 'Owner message: old run.',
      runsInOwnerDm: true
    })
    expect(completion.error).toBeUndefined()
    expect(sends(server)).toHaveLength(0)
  })

  it('sends a long result in full instead of cutting it at the old client cap', async () => {
    const { server, service } = await createHarness({ preferred: APP, ownerChatId: OWNER_DM })
    const tail = 'END OF A LONG RESULT'
    const posted = await service.postToBotOwner({
      botId: BOT_ID,
      text: `${'x'.repeat(10 * 1024)} ${tail}`
    })
    expect(posted.ok).toBe(true)
    const send = sends(server).at(-1)!
    expect(send.content?.length ?? 0).toBeGreaterThan(10 * 1024)
    expect(send.content).toContain(tail)
  })
})
