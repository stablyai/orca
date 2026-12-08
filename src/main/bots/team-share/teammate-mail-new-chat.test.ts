// A teammate's agent mails the shared agent over the share: with `--chat new` the chat that opens is
// the teammate's own everywhere (their list, the Chats person, their work, their workers' tabs),
// whoever else their sending turn was answering.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { EVENT_ONLY_SCHEDULE } from '../../../shared/automation-event-triggers'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { root } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { structuredMailboxCustody } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { botItemMailId, sendBotItemMail } from '../../runtime/rpc/methods/bots-items-mail'
import { deliverPeerMailToBot } from '../../runtime/rpc/methods/orchestration/federation/peer-mail-bot-delivery'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { runtimeBotChats } from '../bot-chat-session'
import { botHomeOfChat, readBotConversationActsFor } from '../bot-conversation-acts-for'
import { botItemsStoreFile } from '../bot-items-input'
import { closeMemberChat } from '../bot-mail-chat'
import { runtimeBotWaits } from '../bot-waits'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import { teammateTabListKey } from './teammate-rules'
import { bot, sessionCreator, stampedDispatch } from './home-worker-start.test-support'
import {
  O,
  rig,
  SCOPE,
  settleTeammateRig,
  stubUserData,
  TEAMMATE
} from './teammate-tabs.test-support'
import { botShareChatIsTheirs } from './bot-share-chats'
import { workerTabPerson } from './chat-tab-person'
import { readWorkPeople } from './work-person'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

const MATE_LIST = teammateTabListKey(TEAMMATE)
// Someone in Slack the teammate's agent is answering while it sends.
const GUEST = { kind: 'person', source: 'slack', userId: 'U-guest', workspaceId: 'T-1', role: null }

let sequence = 0
/** Mail as the host admits it from a share's device (`teammate`), or from the owner's own computer. */
async function mail(
  r: Rig,
  teammate: typeof TEAMMATE | null,
  chat: 'new' | undefined,
  askers: unknown[]
): Promise<string> {
  stubUserData()
  vi.spyOn(r.runtime.bots, 'enabled').mockReturnValue(true)
  sequence += 1
  const messageId = `msg_${String(sequence).padStart(12, '0')}`
  const routed = await deliverPeerMailToBot(
    r.runtime,
    {
      conversationId: `peerconv_${String(sequence).padStart(12, '0')}`,
      messageId,
      to: `bot:${bot(r).name}`,
      senderLabel: "Mate's helper on Mate's Mac",
      subject: 'cut a build',
      type: 'question',
      ...(chat ? { chat } : {}),
      askers
    },
    'peer-fingerprint-mate',
    undefined,
    teammate
  )
  expect(routed).toBe('delivered')
  const to = r.runtime.getOrchestrationDb().getMessageById(messageId)?.to_handle ?? ''
  return to.slice('orca_session_id:'.length)
}

it("lists a teammate's `--chat new` chat as theirs, whoever else their agent was answering", async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const hostBefore = await r.hostChats()

  const plain = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }])
  const mixed = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }, GUEST])
  const home = await mail(r, TEAMMATE, undefined, [{ kind: 'owner' }, GUEST])
  const owners = await mail(r, null, 'new', [{ kind: 'owner' }])

  const person = (chat: string) => r.runtime.chatTabPersonOf(chat)
  expect({ plain: person(plain), mixed: person(mixed), owners: person(owners) }).toEqual({
    plain: MATE_LIST,
    mixed: MATE_LIST,
    owners: 'owner'
  })
  expect(home).toBe(r.homeOf())
  expect(r.mine().chats).toEqual([plain, mixed])
  expect(r.mineSaved()).toEqual([plain, mixed])
  expect(await r.hostChats()).toEqual([...hostBefore, owners])
  // The Slack person still gets their answer: the chat acts for them beside the teammate.
  expect(readBotConversationActsFor(r.runtime, mixed)?.actsFor).toEqual([
    {
      kind: 'person',
      source: 'orca',
      userId: TEAMMATE.accountId,
      name: 'Mate',
      role: 'member',
      workspaceId: null
    },
    GUEST
  ])
  expect(readBotConversationActsFor(r.runtime, owners)).toEqual({ actsFor: [{ kind: 'owner' }] })

  // A mixed chat from before requests named their sender: as it was, the owner's.
  const old = 'chat-old-mixed-0001'
  r.runtime.getOrchestrationDb().recordBotConversationActsFor(old, {
    actsFor: readBotConversationActsFor(r.runtime, mixed)!.actsFor
  })
  const MATE = { accountId: TEAMMATE.accountId }
  const chats = [plain, mixed, owners, old]
  /** Whose each chat is to every reader: the Chats person and the status row (`readWorkPeople`), the
   *  teammate's "mine" filter and Activity, and the tab of a worker the chat starts. */
  const whose = () => {
    const people = readWorkPeople(r.runtime, { chats: chats.map((chatId) => ({ chatId })) }).chats
    const mine = botShareChatIsTheirs(r.runtime, SCOPE)
    return Object.fromEntries(
      chats.map((chatId) => [
        chatId,
        {
          person: people.get(chatId),
          mine: mine(chatId),
          workerTab:
            chatId === old
              ? undefined
              : workerTabPerson(
                  r.runtime.bots.list(),
                  stampedDispatch(r, sessionCreator(chatId)),
                  r.workspace
                )
        }
      ])
    )
  }
  const theirs = { person: MATE, mine: true, workerTab: MATE_LIST }
  const ownerOwn = { person: 'owner', mine: false, workerTab: 'owner' }
  expect(whose()).toEqual({
    [plain]: theirs,
    [mixed]: theirs,
    [owners]: ownerOwn,
    [old]: { person: 'owner', mine: false, workerTab: undefined }
  })

  // Their share removed: the mixed chat falls back as their plain one does.
  r.profile.saveBot({
    ...bot(r),
    shares: bot(r).shares?.filter(
      (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
    )
  })
  const removed = { person: MATE, mine: true, workerTab: 'no-one' }
  expect(whose()).toMatchObject({ [plain]: removed, [mixed]: removed, [owners]: ownerOwn })
  expect({ plain: person(plain), mixed: person(mixed) }).toEqual({
    plain: 'no-one',
    mixed: 'no-one'
  })
})

describe("closed mixed chat's fallback mail lands in the teammate's Home", () => {
  type FallbackChat = 'plain' | 'mixed' | 'owners' | 'old'

  const FALLBACK_CHATS: readonly FallbackChat[] = ['plain', 'mixed', 'owners', 'old']

  async function setupClosedFallbackRig() {
    const r = await rig()
    const agent = bot(r)
    const mateHome = await runtimeBotChats(r.runtime).ensure(agent.id, {
      accountId: TEAMMATE.accountId
    })
    const ownerHome = await runtimeBotChats(r.runtime).ensure(agent.id, 'owner')
    expect(mateHome).not.toBe(ownerHome)

    const plain = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }])
    const mixed = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }, GUEST])
    const owners = await mail(r, null, 'new', [{ kind: 'owner' }])
    // A mixed chat created before requests recorded list_holder: keeps falling back to owner's Home.
    const old = await mail(r, TEAMMATE, 'new', [{ kind: 'owner' }, GUEST])
    r.runtime
      .getOrchestrationDb()
      .db.prepare('UPDATE bot_conversation_acts_for SET list_holder = NULL WHERE session_id = ?')
      .run(old)

    const chats: Record<FallbackChat, string> = { plain, mixed, owners, old }
    const expectedHome: Record<FallbackChat, string> = {
      plain: mateHome,
      mixed: mateHome,
      owners: ownerHome,
      old: ownerHome
    }
    return { r, mateHome, ownerHome, chats, expectedHome }
  }

  /** Closes the chat so it no longer takes mail, handing over any Runs bound to it. */
  async function closeChat(r: Rig, agentId: string, chatId: string): Promise<void> {
    await r.host.setSessionTabVisibility(chatId, false)
    await closeMemberChat(r.runtime, { botId: agentId, sessionId: chatId })
  }

  function openFixtureItems(r: Rig, worker: BotsDbWorkerClient) {
    const fixturePath = botItemsStoreFile(root)
    const openItems = BotsDbWorkerClient.prototype.items
    // Source tests have no bundled worker entry. Leave the real host's cached store in place.
    const useWorker = vi
      .spyOn(BotsDbWorkerClient.prototype, 'items')
      .mockImplementationOnce(function (this: BotsDbWorkerClient, path, around) {
        return openItems.call(path === fixturePath ? worker : this, path, around)
      })
    try {
      return r.runtime.botItems.store()
    } finally {
      useWorker.mockRestore()
    }
  }

  async function readWaitEndedIds(r: Rig, sessionId: string): Promise<string[]> {
    const { journal } = await r.host.conversation(sessionId)
    const ids: string[] = []
    await journal.reads.visitItems({ kinds: ['wait-ended'] }, (_id, _seq, _body, _attr, item) => {
      if (item.body.kind === 'wait-ended') {
        ids.push(item.body.automation.id)
      }
    })
    return ids
  }

  it("routes a closed mixed chat's worker report to the teammate's Home", async () => {
    const { r, chats, expectedHome } = await setupClosedFallbackRig()
    const db = r.runtime.getOrchestrationDb()
    const agentId = bot(r).id

    const results: Record<string, string | null> = {}
    for (const kind of FALLBACK_CHATS) {
      const chatId = chats[kind]
      expect(isOrcaSessionId(chatId)).toBe(true)
      if (!isOrcaSessionId(chatId)) {
        continue
      }
      const run = db.createRun({
        objective: `work-${kind}`,
        coordinatorHandle: null,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: chatId
      })
      const task = db.createTask({ runId: run.id, spec: `spec-${kind}` })
      const workerHandle = `worker-${kind}`
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: workerHandle,
        creator: sessionCreator(chatId),
        maxDepth: Number.MAX_SAFE_INTEGER
      })

      await closeChat(r, agentId, chatId)

      const sent = await r.send(
        'owner-desk',
        'orchestration.send',
        {
          from: workerHandle,
          type: 'worker_done',
          subject: `done-${kind}`,
          body: 'completed',
          payload: JSON.stringify({
            taskId: task.id,
            dispatchId: dispatch.id,
            outcome: 'succeeded'
          })
        },
        'runtime',
        ORCHESTRATION_CONTRACT_VERSION
      )
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true })
      const mailbox = `run:${run.id}`
      expect(db.getUnreadMessages(mailbox)).toMatchObject([
        { type: 'worker_done', subject: `done-${kind}` }
      ])
      const custody = structuredMailboxCustody(mailbox, db)
      results[kind] = typeof custody === 'object' ? custody.sessionId : null
    }

    expect(results).toEqual(expectedHome)

    // Share removed: mixed chat falls back to owner's Home, same as a plain teammate chat.
    r.profile.saveBot({
      ...bot(r),
      shares: bot(r).shares?.filter(
        (share) => share.kind !== 'account' || share.accountId !== TEAMMATE.accountId
      )
    })
    expect({
      plain: botHomeOfChat(r.runtime, bot(r), chats.plain),
      mixed: botHomeOfChat(r.runtime, bot(r), chats.mixed)
    }).toEqual({ plain: 'owner', mixed: 'owner' })
  })

  it("routes a closed mixed chat's item mail to the teammate's Home", async () => {
    const { r, chats, expectedHome } = await setupClosedFallbackRig()
    const db = r.runtime.getOrchestrationDb()
    const agentId = bot(r).id
    const worker = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)

    try {
      const items = openFixtureItems(r, worker)
      const results: Record<string, string | undefined> = {}
      for (const kind of FALLBACK_CHATS) {
        const chatId = chats[kind]
        const { uid } = await items.add(
          {
            ownerBotId: agentId,
            chatId,
            source: { kind: 'chat', title: kind },
            title: `item-${kind}`,
            status: 'planned',
            links: []
          },
          { kind: 'bot', botId: agentId, chatId }
        )

        await closeChat(r, agentId, chatId)

        await items.ownerComment(uid, `check-${kind}`, { kind: 'owner' })
        const owed = (await items.owedMail(0)).mails.find((entry) => entry.chatId === chatId)
        expect(owed).toBeDefined()
        expect(await sendBotItemMail(r.runtime, owed!)).toBe(true)
        const to = db.getMessageById(botItemMailId(owed!.id))?.to_handle
        results[kind] = to?.slice('orca_session_id:'.length)
      }

      expect(results).toEqual(expectedHome)
    } finally {
      r.runtime.botItems.dispose()
      worker.dispose()
      closeBotsDbStores()
    }
  })

  it("routes a wait made in a closed mixed chat to the teammate's Home", async () => {
    const { r, mateHome, ownerHome, chats } = await setupClosedFallbackRig()
    const agentId = bot(r).id
    const waitTrigger = {
      ...EVENT_ONLY_SCHEDULE,
      // ast-grep-ignore: test-no-wall-clock -- automation.create validates once.by against createdAt (real wall clock).
      once: { by: Date.now() + 3_600_000 }
    }
    const waits = runtimeBotWaits(r.runtime)
    const localAutomations = new RpcDispatcher({
      runtime: r.runtime,
      methods: AUTOMATION_METHODS
    })

    const stampedHomes: Record<string, string | undefined> = {}
    const created = new Map<FallbackChat, Automation>()
    for (const kind of FALLBACK_CHATS) {
      const chatId = chats[kind]
      const response = await localAutomations.dispatch({
        id: `wait-${kind}`,
        authToken: '',
        method: 'automation.create',
        params: {
          name: `wait-${kind}`,
          prompt: 'check status',
          agentId: 'codex',
          workspaceMode: 'existing',
          ...waitTrigger,
          callerSessionId: chatId,
          bot: { botId: agentId, runsIn: 'chat', resultsTo: 'chat' }
        }
      })
      expect(response, JSON.stringify(response)).toMatchObject({ ok: true })
      const automation = r.runtime.listAutomations().find((entry) => entry.name === `wait-${kind}`)
      expect(automation).toBeDefined()
      created.set(kind, automation!)
      stampedHomes[kind] = automation!.bot?.home
    }

    expect(stampedHomes).toEqual({
      plain: TEAMMATE.accountId,
      mixed: TEAMMATE.accountId,
      owners: undefined,
      old: undefined
    })

    const unstamped = new Map<FallbackChat, Automation>()
    for (const kind of FALLBACK_CHATS) {
      const chatId = chats[kind]
      const wait = created.get(kind)!
      // An unstamped wait (saved without `home`) also falls back via the closed chat's Home rule.
      const { home: _stripped, ...targetWithoutHome } = wait.bot!
      const fallbackWait = await r.runtime.createAutomation({
        name: `wait-unstamped-${kind}`,
        prompt: 'check status',
        agentId: 'codex',
        workspaceMode: 'existing',
        ...waitTrigger,
        bot: targetWithoutHome
      })
      unstamped.set(kind, fallbackWait)
      await closeChat(r, agentId, chatId)
      await waits.expire(wait)
      await waits.expire(fallbackWait)
    }

    await vi.waitFor(async () => {
      const mateCards = await readWaitEndedIds(r, mateHome)
      const ownerCards = await readWaitEndedIds(r, ownerHome)
      expect(mateCards.length + ownerCards.length).toBe(8)
    })

    expect(new Set(await readWaitEndedIds(r, mateHome))).toEqual(
      new Set([
        created.get('plain')!.id,
        unstamped.get('plain')!.id,
        created.get('mixed')!.id,
        unstamped.get('mixed')!.id
      ])
    )
    expect(new Set(await readWaitEndedIds(r, ownerHome))).toEqual(
      new Set([
        created.get('owners')!.id,
        unstamped.get('owners')!.id,
        created.get('old')!.id,
        unstamped.get('old')!.id
      ])
    )
  })
})
