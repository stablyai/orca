import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import type {
  ExternalConversationLink,
  ExternalConversationOpener
} from '../../shared/connectors/external-conversation-link'
import { makeTestBot } from '../bots/bot.test-fixture'
import { runtimeFeishuResult } from '../bots/bot-run-result-feishu'
import type { BotRunDeliveryDependencies } from '../bots/bot-run-results'
import { deliverBotRunResult } from '../bots/bot-run-results'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { chatPaneKey } from '../external-conversations/external-conversation-chat'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { FakeLarkServer } from './__tests__/fake-lark-server'
import { larkReplyAccount } from './lark-bridge'
import { LarkCredentialStore } from './lark-credential-store'
import { LarkHostService } from './lark-host-service'
import { larkConversationExternalId } from './lark-message-text'
import { larkOwnerPostUuid } from './lark-owner-dm'
import { deliverLarkMirrorTurn, larkMirrorUuid } from './lark-mirror'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const DM_CHAT = 'oc_dm_ada'
const DM_EXTERNAL_ID = larkConversationExternalId(APP, DM_CHAT)
const OWNER_OPEN_ID = 'ou_owner_ada'
const WORKTREE = 'folder:scout'
const DM_SESSION = 'sess_dm_ada'

// The turn-end the decision seam (endLarkUnaskedTurn) emits for a turn the DM didn't ask for: pane and
// workspace are the ending chat's own, exactly as conversationPane names them (the link's own paneKey,
// which chatLink derives from the session). A test that ends the turn of another chat (a rebind)
// passes that chat's session or workspace.
function mirrorTurnEnd(
  externalId: string,
  turnId: number,
  text: string,
  at: number,
  chat: { sessionId?: string; worktreeId?: string } = {}
): ConversationEvent {
  return {
    kind: 'turn-ended',
    conversation: { source: 'lark', externalId },
    worktreeId: chat.worktreeId ?? WORKTREE,
    paneKey: chatPaneKey(chat.sessionId ?? DM_SESSION),
    turnId,
    stopReason: 'success',
    origin: 'local',
    mirror: true,
    lastAssistantMessage: text,
    at
  }
}

// A bot-chat DM link as the seam stores it; the opener is what the owner gate stamped on delivery.
function dmLink(
  externalId: string,
  opener: ExternalConversationOpener,
  sessionId: string
): ExternalConversationLink {
  return {
    source: 'lark',
    externalId,
    sessionId,
    agent: 'claude',
    paneKey: chatPaneKey(sessionId),
    bot: { kind: 'bot-chat', botId: 'bot-scout' },
    opener,
    createdAt: 100
  }
}

function makeFakeSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const starts: { externalId: string }[] = []
  const links = new Map<string, ExternalConversationLink>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) => {
      const link = links.get(key.externalId)
      return link ? { worktreeId: WORKTREE, sessionId: link.sessionId } : null
    },
    linkForSession: (sessionId: string) =>
      [...links.values()].find((link) => link.sessionId === sessionId),
    start: async (_host: unknown, key: { externalId: string }) => {
      starts.push({ externalId: key.externalId })
      return { conversation: key, initial: { outcome: 'accepted' } }
    },
    send: async () => ({ outcome: 'accepted' }),
    answer: async () => ({ outcome: 'accepted' }),
    cancel: async () => ({ outcome: 'accepted' })
  } as unknown as ExternalConversationSeam
  return {
    seam,
    starts,
    links,
    emit: (event: ConversationEvent) => {
      for (const listener of listeners) {
        listener(event)
      }
    }
  }
}

function makeFakeReplyJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const sentKeys: { account: string; deliveryId: string }[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        sentKeys.push(k)
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }
  return { journal, rows, sentKeys }
}

describe('Lark mirror: a turn the owner DM did not ask for', () => {
  const dirs: string[] = []
  const servers: FakeLarkServer[] = []
  const services: LarkHostService[] = []
  let previousSecretStore: PropertyDescriptor | undefined
  type Harness = Awaited<ReturnType<typeof createHarness>>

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

  async function createHarness(options: { ownerChatId?: string } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'lark-mirror-test-'))
    dirs.push(dir)
    const server = new FakeLarkServer()
    server.registerApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    await server.start()
    servers.push(server)

    const bots: Bot[] = [
      makeTestBot({ id: 'bot-scout', name: 'Scout', larkApps: [{ appId: APP, region: 'lark' }] })
    ]
    const credStore = new LarkCredentialStore(join(dir, 'apps.enc'))
    const stateStore = new LarkStateStore(':memory:')
    const fake = makeFakeSeam()
    // The owner's DM link, opener stamped from the trusted owner gate (role owner, the paired id).
    fake.links.set(
      DM_EXTERNAL_ID,
      dmLink(DM_EXTERNAL_ID, { role: 'owner', dm: true, openId: OWNER_OPEN_ID }, DM_SESSION)
    )
    const replyOutbox = makeFakeReplyJournal()
    await credStore.saveApp({
      appId: APP,
      appSecret: 'sec_scout_1',
      region: 'lark',
      botId: 'bot-scout',
      ownerOpenId: OWNER_OPEN_ID,
      ...(options.ownerChatId ? { ownerChatId: options.ownerChatId } : {}),
      botOpenId: 'ou_bot_scout',
      botName: 'Scout'
    })
    const service = new LarkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fake.seam,
      host: () => ({}),
      replyJournal: () => replyOutbox.journal,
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
    return { server, service, stateStore, fake, replyOutbox }
  }

  const answerOps = (server: FakeLarkServer, text: string) =>
    server.ops.filter((op) => op.kind === 'send' && op.content?.includes(text))

  // The delivery gate itself, awaited: a refusal is the call's return, and an accepted end is awaited
  // through its own post, so an assertion about the fake server never races a request still in flight.
  const deliverMirror = async (harness: Harness, event: ConversationEvent) => {
    const app = await harness.service.credentialStore.getApp(APP)
    await deliverLarkMirrorTurn(
      {
        stateStore: harness.stateStore,
        getBotNameForApp: () => 'Scout',
        seam: () => harness.fake.seam,
        getOwnerOpenId: () => app?.ownerOpenId ?? null
      },
      new Set(),
      harness.service.getRestClient(APP),
      event
    )
  }

  it('delivers the reply once to the bound DM, and a re-run of the same turn is a no-op', async () => {
    const { server, service, fake } = await createHarness()
    const sends = vi.spyOn(service.getRestClient(APP)!, 'sendMessage')

    // A worker's report woke the chat: no inbound delivery, so no status-card slot and no outbox row.
    fake.emit(mirrorTurnEnd(DM_EXTERNAL_ID, 1_000, 'Worker result: all green.', 1_700_000_005_000))
    await vi.waitFor(() => expect(answerOps(server, 'Worker result: all green.')).toHaveLength(1))
    const card = answerOps(server, 'Worker result: all green.')[0]!
    expect(card.targetId).toBe(DM_CHAT)
    expect(card.uuid).toBeTruthy()

    // A retry/restart re-runs the same turn end (same turnId, even a different end clock): the stable
    // uuid makes Lark return the first card, not a second. Wait for both retry requests to run and
    // resolve before counting — a deduped send records no new op, so the count alone can't see them.
    fake.emit(mirrorTurnEnd(DM_EXTERNAL_ID, 1_000, 'Worker result: all green.', 1_700_000_009_000))
    fake.emit(mirrorTurnEnd(DM_EXTERNAL_ID, 1_000, 'Worker result: all green.', 1_700_000_009_000))
    await vi.waitFor(() => expect(sends).toHaveBeenCalledTimes(3))
    await Promise.all(sends.mock.results.map((result) => result.value))
    expect(answerOps(server, 'Worker result: all green.')).toHaveLength(1)
  })

  it('never doubles a turn that already drains through the reply outbox', async () => {
    const { server, service, fake, replyOutbox } = await createHarness()

    // The asked-for turn: its answer is an owed outbox row, and its end is state-only (no mirror).
    replyOutbox.rows.push({
      account: larkReplyAccount(APP),
      deliveryId: 'om_asked',
      conversation: { source: 'lark', externalId: DM_EXTERNAL_ID },
      sessionId: 'sess_1',
      epoch: 'ep_1',
      messageId: 'm_asked',
      queued: false,
      fill: {
        outcome: 'answered',
        answerDeliveryId: 'om_asked',
        prose: 'Asked answer.',
        tookMs: 2_000,
        filledAt: 1_700_000_004_000
      }
    })
    fake.emit({
      kind: 'turn-ended',
      conversation: { source: 'lark', externalId: DM_EXTERNAL_ID },
      worktreeId: WORKTREE,
      paneKey: chatPaneKey(DM_SESSION),
      turnId: 3_000,
      stopReason: 'success',
      stateOnly: true,
      at: 1_700_000_005_000
    })
    service.repliesFilled()
    await vi.waitFor(() => expect(answerOps(server, 'Asked answer.')).toHaveLength(1))
    // The outbox acknowledgement lands after delivery resolves; wait for it rather than racing it.
    await vi.waitFor(() => expect(replyOutbox.sentKeys).toHaveLength(1))

    // A later unasked turn in the same DM posts its own reply once, beside the asked answer.
    fake.emit(mirrorTurnEnd(DM_EXTERNAL_ID, 4_000, 'Later worker result.', 1_700_000_008_000))
    await vi.waitFor(() => expect(answerOps(server, 'Later worker result.')).toHaveLength(1))
    expect(answerOps(server, 'Asked answer.')).toHaveLength(1)
  })

  it('never consumes a queued delivery slot when a mirror turn ends', async () => {
    const { server, fake } = await createHarness()
    const chatId = 'oc_dm_race'
    const externalId = larkConversationExternalId(APP, chatId)
    // An inbound DM opens a status-card slot for its own (asked-for) turn.
    await server.pushEvent(APP, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: OWNER_OPEN_ID }, sender_type: 'user' },
      message: {
        message_id: 'om_race',
        chat_id: chatId,
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'asked question' })
      }
    })
    await vi.waitFor(() => expect(fake.starts).toHaveLength(1))
    // The delivery linked the owner's DM (the fake seam does not write links itself).
    fake.links.set(
      externalId,
      dmLink(externalId, { role: 'owner', dm: true, openId: OWNER_OPEN_ID }, 'sess_dm_race')
    )
    const statusCard = server.ops.find(
      (op) => op.kind === 'send' && op.targetId === chatId && op.content?.includes('Thinking')
    )!

    // A mirror turn ends while that slot waits: its reply posts, but the slot is untouched.
    fake.emit(
      mirrorTurnEnd(externalId, 9_000, 'mirror reply beside the slot', 1_700_000_006_000, {
        sessionId: 'sess_dm_race'
      })
    )
    await vi.waitFor(() =>
      expect(answerOps(server, 'mirror reply beside the slot')).toHaveLength(1)
    )
    expect(
      server.ops.some((op) => op.kind === 'delete' && op.messageId === statusCard.messageId)
    ).toBe(false)

    // The slot still lives: its prompt posts, proving the mirror end did not shift it.
    fake.emit({
      kind: 'prompt',
      conversation: { source: 'lark', externalId },
      worktreeId: WORKTREE,
      paneKey: chatPaneKey('sess_dm_race'),
      prompt: {
        promptId: 'prompt_race',
        kind: 'approval',
        tool: 'Bash',
        summary: 'slot-still-alive',
        options: [{ id: 'allow', label: 'Allow' }],
        raisedBy: 'conversation'
      }
    })
    await vi.waitFor(() =>
      expect(server.ops.some((op) => op.content?.includes('Approve Bash'))).toBe(true)
    )
  })

  it('leaves group threads alone: mirroring is gated to the owner DM', async () => {
    const { server, stateStore, fake } = await createHarness()
    stateStore.upsertThread({
      appId: APP,
      threadId: 'omt_group_root',
      rootMessageId: 'om_group_root',
      chatId: 'oc_eng',
      botId: 'bot-scout',
      now: 1_700_000_000_000
    })
    const groupExternalId = larkConversationExternalId(APP, 'omt_group_root')
    fake.emit(
      mirrorTurnEnd(groupExternalId, 5_000, 'group turn must stay in Orca', 1_700_000_006_000)
    )
    fake.emit(mirrorTurnEnd(DM_EXTERNAL_ID, 6_000, 'dm sentinel', 1_700_000_007_000))
    await vi.waitFor(() => expect(answerOps(server, 'dm sentinel')).toHaveLength(1))
    expect(answerOps(server, 'group turn must stay in Orca')).toHaveLength(0)
  })

  it('never mirrors a turn to a member’s DM, while the owner’s DM still receives it', async () => {
    const { server, fake } = await createHarness()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const memberExternalId = larkConversationExternalId(APP, 'oc_dm_bob')
    // A member's DM displaced the owner's link on the bot's shared Chat: its turn must not post there.
    fake.links.set(
      memberExternalId,
      dmLink(memberExternalId, { role: 'member', dm: true, openId: 'ou_member_bob' }, 'sess_dm_bob')
    )
    fake.emit(
      mirrorTurnEnd(memberExternalId, 7_000, 'member must not see this', 1_700_000_006_000, {
        sessionId: 'sess_dm_bob'
      })
    )
    fake.emit(mirrorTurnEnd(DM_EXTERNAL_ID, 8_000, 'owner result', 1_700_000_007_000))
    await vi.waitFor(() => expect(answerOps(server, 'owner result')).toHaveLength(1))
    expect(answerOps(server, 'member must not see this')).toHaveLength(0)
    expect(
      warn.mock.calls.some(
        ([msg]) => typeof msg === 'string' && msg.includes('mirrored turn refused')
      )
    ).toBe(true)
  })

  it('refuses a DM whose opener is not the credential’s current owner', async () => {
    const harness = await createHarness()
    const { server, fake } = harness
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const staleExternalId = larkConversationExternalId(APP, 'oc_dm_stale')
    // role 'owner' but an id that is no longer the paired owner: the live credential check refuses it.
    fake.links.set(
      staleExternalId,
      dmLink(
        staleExternalId,
        { role: 'owner', dm: true, openId: 'ou_previous_owner' },
        'sess_dm_stale'
      )
    )
    // Awaited through the real gate, so the stale branch has returned before the server is read: a
    // regression that accepted it would have posted (or failed to post) by then, not stayed in flight.
    await deliverMirror(
      harness,
      mirrorTurnEnd(staleExternalId, 11_000, 'stale owner must not see this', 1_700_000_006_000, {
        sessionId: 'sess_dm_stale'
      })
    )
    expect(answerOps(server, 'stale owner must not see this')).toHaveLength(0)

    // Positive control: the credential's own owner DM still receives its unasked turn, once.
    await deliverMirror(
      harness,
      mirrorTurnEnd(DM_EXTERNAL_ID, 12_000, 'current owner result', 1_700_000_007_000)
    )
    expect(answerOps(server, 'current owner result')).toHaveLength(1)
  })

  it('refuses an end whose DM was rebound to another chat, and posts the bound chat’s own', async () => {
    const harness = await createHarness()
    const { server, fake } = harness
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const owner: ExternalConversationOpener = { role: 'owner', dm: true, openId: OWNER_OPEN_ID }
    // The turn ended while the DM was bound to an older chat, and a new Home Chat has taken the DM
    // since (a rebind rewrites the link, same DM, new pane): the older end is stale.
    fake.links.set(DM_EXTERNAL_ID, dmLink(DM_EXTERNAL_ID, owner, 'sess_replaced'))
    const staleEnd = mirrorTurnEnd(
      DM_EXTERNAL_ID,
      13_000,
      'replaced chat must stay in Orca',
      1_700_000_006_000,
      { sessionId: 'sess_replaced' }
    )
    fake.links.set(DM_EXTERNAL_ID, dmLink(DM_EXTERNAL_ID, owner, DM_SESSION))
    await deliverMirror(harness, staleEnd)
    expect(answerOps(server, 'replaced chat must stay in Orca')).toHaveLength(0)
    expect(
      warn.mock.calls.some(([msg]) =>
        typeof msg === 'string' ? msg.includes('the DM is bound to another chat') : false
      )
    ).toBe(true)

    // A chat in another workspace is not the bound one either, even with the pane name matching.
    await deliverMirror(
      harness,
      mirrorTurnEnd(
        DM_EXTERNAL_ID,
        14_000,
        'other workspace must stay in Orca',
        1_700_000_007_000,
        {
          worktreeId: 'folder:elsewhere'
        }
      )
    )
    expect(answerOps(server, 'other workspace must stay in Orca')).toHaveLength(0)

    // The bound chat's own unasked end still posts, once.
    await deliverMirror(
      harness,
      mirrorTurnEnd(DM_EXTERNAL_ID, 15_000, 'bound chat result', 1_700_000_008_000)
    )
    expect(answerOps(server, 'bound chat result')).toHaveLength(1)
  })

  it('sends one card for a run in the owner DM, and after a rebind the proactive post rather than the stale mirror', async () => {
    const harness = await createHarness({ ownerChatId: DM_CHAT })
    const { server, fake, service } = harness
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const runDeps = () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult and deliverBotRunResult read only the deps named here.
      ({
        runsInOwnerDm: (sessionId: string) => service.ownerDmSession(sessionId),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtimeFeishuResult reads only runtime.larkHost.
        ...runtimeFeishuResult({ larkHost: service } as unknown as OrcaRuntimeService),
        noteToRun: async () => {}
      }) as unknown as BotRunDeliveryDependencies
    // The run's result over its real path: the same call the runtime makes for `--results-to feishu`.
    const runResult = async (sessionId: string, message: string) =>
      deliverBotRunResult(runDeps(), {
        automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
        run: { id: 'run-1', trigger: 'scheduled' },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads id, name, agent and larkApps.
        bot: {
          id: 'bot-scout',
          name: 'Scout',
          agent: 'claude',
          larkApps: [{ appId: APP, region: 'lark' }]
        } as unknown as Bot,
        target: { runsIn: 'new', resultsTo: 'feishu', letBotReact: false },
        sessionId,
        ended: { outcome: 'success', message }
      })

    // A run in the DM's own conversation: the proactive post stands aside, so the mirror's card is the
    // only one the run can produce.
    const boundText = 'Nightly check is green.'
    expect((await runResult(DM_SESSION, boundText)).error).toBeUndefined()
    expect(answerOps(server, boundText)).toHaveLength(0)
    await deliverMirror(
      harness,
      mirrorTurnEnd(DM_EXTERNAL_ID, 21_000, boundText, 1_700_000_006_000)
    )
    expect(answerOps(server, boundText)).toHaveLength(1)
    expect(answerOps(server, boundText)[0]!.targetId).toBe(DM_CHAT)

    // The DM is rebound to a new Home Chat before the older run's end is delivered: that end is stale,
    // so only the run's own proactive post reaches the DM, and it reaches it once.
    fake.links.set(
      DM_EXTERNAL_ID,
      dmLink(DM_EXTERNAL_ID, { role: 'owner', dm: true, openId: OWNER_OPEN_ID }, 'sess_rebound')
    )
    const reboundText = 'Nightly check is green after the rebind.'
    expect((await runResult(DM_SESSION, reboundText)).error).toBeUndefined()
    await deliverMirror(
      harness,
      mirrorTurnEnd(DM_EXTERNAL_ID, 22_000, reboundText, 1_700_000_007_000, {
        sessionId: DM_SESSION
      })
    )
    const reboundCards = answerOps(server, reboundText)
    expect(reboundCards).toHaveLength(1)
    expect(reboundCards[0]!.uuid).toBe(larkOwnerPostUuid('run-result:run-1'))
    expect(
      warn.mock.calls.some(([msg]) =>
        typeof msg === 'string' ? msg.includes('the DM is bound to another chat') : false
      )
    ).toBe(true)
  })

  it('keeps every derived delivery uuid within Lark’s 50-character limit', () => {
    const uuid = larkMirrorUuid(DM_EXTERNAL_ID, 1_000, 1_700_000_005_000)
    for (const derived of [uuid, `${uuid}:card`, `${uuid}:file`]) {
      expect(derived.length).toBeLessThanOrEqual(50)
    }
    // Stable per turn (the turn's start names it, not the end clock); distinct across turns.
    expect(larkMirrorUuid(DM_EXTERNAL_ID, 1_000, 1)).toBe(larkMirrorUuid(DM_EXTERNAL_ID, 1_000, 2))
    expect(larkMirrorUuid(DM_EXTERNAL_ID, 1_000, 1)).not.toBe(
      larkMirrorUuid(DM_EXTERNAL_ID, 2_000, 1)
    )
    // A turn with no start (it began before the watch, e.g. across a restart) is named by its end
    // clock instead: the same end is one card, a different end a second one. Nothing re-runs a mirror
    // delivery, so this fallback is documented rather than durable.
    expect(larkMirrorUuid(DM_EXTERNAL_ID, null, 3)).toBe(larkMirrorUuid(DM_EXTERNAL_ID, null, 3))
    expect(larkMirrorUuid(DM_EXTERNAL_ID, null, 3)).not.toBe(
      larkMirrorUuid(DM_EXTERNAL_ID, null, 4)
    )
  })
})
