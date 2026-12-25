// Every way a chat is created in a shared agent's Home names its tab's person before the chat exists,
// from its creator: a teammate's (or work a teammate's chat started) lands in their own list only, an
// unattributed one in no list, and the owner sees nothing of either. The owner's own chats and
// workers, and the bot's answers to outsiders, land in the owner's tabs as they always did.
import { afterEach, expect, it } from 'vitest'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import { startBotSession } from '../bot-chat-session'
import { runtimeBotConversations } from '../bot-conversations'
import { ConnectorAsker } from '../../../shared/connector-asker-contract'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { publishChatTabInBackground } from '../../runtime/session-tabs/chat/background-chat-tab-publication'
import { readBotConversationActsFor } from '../access/bot-conversation-acts-for'
import { teammateTabListKey } from './teammate-rules'
import { savedIds } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { ownerUntouchedBy } from './owner-untouched-by.test-support'
import { bot, hostChatsOf, sessionCreator, startWorker } from './home-worker-start.test-support'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { C, O, rig, settleTeammateRig, stubUserData, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

const SLACK_LINKED_MATE: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U-mate',
  workspaceId: null,
  role: 'member',
  viaAccount: TEAMMATE.accountId
}
const SLACK_OUTSIDER: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U-outsider',
  workspaceId: null,
  role: null
}

it('opens a Slack-linked teammate’s bot chat in their own list, its host row unset', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  let sessionId = ''

  await ownerUntouchedBy(r, async () => {
    stubUserData()
    sessionId = await startBotSession(r.runtime, bot(r), {
      actsFor: { actsFor: [SLACK_LINKED_MATE] }
    })
  })

  expect(r.mine().chats).toEqual([sessionId])
  expect(r.mineSaved()).toEqual([sessionId])
  expect(await r.hostChats()).toEqual([O])
  expect(r.host.isSessionTabVisible(sessionId)).toBe(false)
})

it('places a teammate’s worker, and the helper it starts, in the teammate’s own list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  const workers: string[] = []

  await ownerUntouchedBy(
    r,
    async () => {
      const w1 = await startWorker(r, sessionCreator(C))
      const w2 = await startWorker(r, { kind: 'terminal', handle: w1.handle, paneKey: w1.paneKey })
      workers.push(w1.sessionId, w2.sessionId)
    },
    { dispatches: true }
  )

  expect(r.mine().chats).toEqual([C, ...workers])
  expect(r.mineSaved()).toEqual([C, ...workers])
  expect(workers.map((id) => r.host.isSessionTabVisible(id))).toEqual([false, false])
})

it('closes a teammate’s worker in their own list and reopens it there, never the owner’s', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  const worker = await startWorker(r, sessionCreator(C))

  await ownerUntouchedBy(
    r,
    () =>
      closeStructuredAgentSessionChild(worker.sessionId, {
        evictedBy: 'worker-stop',
        runtime: r.runtime
      }),
    { ends: true }
  )
  expect(r.mine().chats).toEqual([C])
  expect(r.mineSaved()).toEqual([C])

  await ownerUntouchedBy(r, () => publishChatTabInBackground(r.runtime, r.host, worker.sessionId))
  expect(r.mine().chats).toEqual([C, worker.sessionId])
  expect(r.host.isSessionTabVisible(worker.sessionId)).toBe(false)
})

// Old data: chats from before Orca stamped whom a Home chat acts for. Every build that let a
// teammate create one stamped theirs, so an unrecorded Home chat is the owner's.
it('lands the workers of the owner’s unrecorded Home chats in his tabs', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  stubUserData()
  // A Slack or GitHub thread's chat, as a wake starts it: background, its asker not yet recorded.
  const thread = await startBotSession(r.runtime, bot(r), { background: true })
  expect(readBotConversationActsFor(r.runtime, O)).toBeUndefined()

  const fromOld = (await startWorker(r, sessionCreator(O))).sessionId
  const fromThread = (await startWorker(r, sessionCreator(thread))).sessionId

  expect(await r.hostChats()).toEqual([O, fromOld, fromThread])
  expect(savedIds(r)).toEqual([O, fromOld, fromThread])
  expect([fromOld, fromThread].map((id) => r.host.isSessionTabVisible(id))).toEqual([true, true])
  expect(r.mine().chats).toEqual([])
})

it('places a Home worker a teammate’s chat elsewhere started in their own list, stamped as it is created', async () => {
  const r = await rig({ home: 'other' })
  const elsewhere = await r.create('mate-desk')
  let worker = ''

  await ownerUntouchedBy(
    r,
    async () => {
      worker = (await startWorker(r, sessionCreator(elsewhere), r.home)).sessionId
    },
    { dispatches: true, home: r.home }
  )

  expect(await hostChatsOf(r, r.home)).toEqual([])
  expect(r.mine().chats).toContain(worker)
  expect(r.host.isSessionTabVisible(worker)).toBe(false)

  // Brought back, it is in their list still, never the owner's.
  await ownerUntouchedBy(r, () => publishChatTabInBackground(r.runtime, r.host, worker), {
    home: r.home
  })
  expect(await hostChatsOf(r, r.home)).toEqual([])
  expect(r.mine().chats).toContain(worker)
})

it('keeps the owner’s workers in the owner’s tabs: from his Home Chat, elsewhere, unshared', async () => {
  const r = await rig({ home: 'other' })
  stubUserData()
  const ownerChat = await startBotSession(r.runtime, bot(r), {
    actsFor: { actsFor: [...OWNER_ACTS_FOR] }
  })
  const fromHome = (await startWorker(r, sessionCreator(ownerChat), r.home)).sessionId
  const elsewhere = (await startWorker(r, sessionCreator(O))).sessionId
  const unstarted = (await startWorker(r, { kind: 'system' })).sessionId
  startTerminalsOnTheHost(r)
  const ownerTerminal = await openTerminal(r, 'owner-desk')
  const fromTerminal = (
    await startWorker(r, { kind: 'terminal', handle: ownerTerminal.terminal }, r.home)
  ).sessionId
  // The owner's Home Chat from before Orca recorded whom a chat acts for.
  r.profile.saveBot({ ...bot(r), chatSessionId: O })
  const fromHomeChat = (await startWorker(r, sessionCreator(O), r.home)).sessionId

  expect(await hostChatsOf(r, r.home)).toEqual([ownerChat, fromHome, fromTerminal, fromHomeChat])
  expect(await hostChatsOf(r, r.workspace)).toEqual([elsewhere, unstarted])
  expect(r.mine().chats).toEqual([])
  for (const id of [ownerChat, fromHome, elsewhere, unstarted, fromTerminal, fromHomeChat]) {
    expect(r.host.isSessionTabVisible(id)).toBe(true)
  }

  // An agent shared with no one has one list, the owner's: a worker no chat started stays there.
  r.profile.saveBot({ ...bot(r), shares: [] })
  const unshared = (await startWorker(r, { kind: 'system' }, r.home)).sessionId
  expect(await hostChatsOf(r, r.home)).toContain(unshared)
  expect(r.host.isSessionTabVisible(unshared)).toBe(true)
})

it('opens the bot’s answers to outsiders in the owner’s tabs, as before', async () => {
  const r = await rig()
  stubUserData()

  const unknown = await startBotSession(r.runtime, bot(r), {
    actsFor: { actsFor: [{ kind: 'unknown' }] }
  })
  const outsider = await startBotSession(r.runtime, bot(r), {
    actsFor: { actsFor: [SLACK_OUTSIDER] }
  })

  expect(await r.hostChats()).toEqual([unknown, outsider])
  expect(r.mine().chats).toEqual([])
  expect([unknown, outsider].map((id) => r.host.isSessionTabVisible(id))).toEqual([true, true])
})

it('places a worker a teammate’s own terminal started in the teammate’s own list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  startTerminalsOnTheHost(r)
  const terminal = await openTerminal(r, 'mate-desk')
  let worker = ''

  await ownerUntouchedBy(
    r,
    async () => {
      worker = (await startWorker(r, { kind: 'terminal', handle: terminal.terminal })).sessionId
    },
    { dispatches: true }
  )

  expect(r.mine().chats).toEqual([worker])
  expect(await r.hostChats()).toEqual([O])
  expect(r.host.isSessionTabVisible(worker)).toBe(false)

  // Once that terminal is gone, whose the worker is stays as it was stamped when it started;
  // closing it drops it from their list, and only theirs.
  await r.call('mate-desk', 'session.tabs.close', {
    worktree: `id:${r.workspace}`,
    tabId: terminal.id,
    reason: 'user'
  })
  await r.runtime.onPtyExit(terminal.ptyId, 0)
  // As after a restart that did not bring the terminal back: the host no longer knows it.
  r.runtime['terminalIdentity'].removePty(terminal.ptyId)
  expect(r.runtime.chatTabPersonOf(worker)).toBe(teammateTabListKey(TEAMMATE))
  await ownerUntouchedBy(
    r,
    () =>
      closeStructuredAgentSessionChild(worker, { evictedBy: 'worker-stop', runtime: r.runtime }),
    { ends: true }
  )
  expect(r.mine().chats).toEqual([])
  expect(r.mineSaved()).toEqual([])
})

it('stamps a Slack thread’s chat as it is opened, so a linked teammate’s thread work lands in their list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  stubUserData()
  const bots = runtimeBotConversations(r.runtime)
  const opened = (userId: string, role: 'owner' | 'member', viaAccount?: string) =>
    bots.open(
      { kind: 'bot', botId: TEAMMATE.botId },
      {
        key: { source: 'slack', externalId: `T1:C1:${userId}` },
        // As the cloud delivers it: the Slack login's linked Orca account rides on the asker.
        asker: ConnectorAsker.parse({
          userId,
          role,
          place: { kind: 'public_channel', id: 'C1' },
          text: 'look into it',
          context: [],
          ...(viaAccount ? { viaAccount } : {})
        })
      }
    )

  const mates = (await opened('U-mate', 'member', TEAMMATE.accountId)).sessionId
  const owners = (await opened('U-owner', 'owner')).sessionId
  const outsiders = (await opened('U-outsider', 'member')).sessionId
  expect(readBotConversationActsFor(r.runtime, mates)?.actsFor).toMatchObject([
    { source: 'slack', userId: 'U-mate', viaAccount: TEAMMATE.accountId }
  ])
  let mateWork = ''
  await ownerUntouchedBy(
    r,
    async () => {
      mateWork = (await startWorker(r, sessionCreator(mates))).sessionId
    },
    { dispatches: true }
  )
  const ownerWork = (await startWorker(r, sessionCreator(owners))).sessionId
  const outsiderWork = (await startWorker(r, sessionCreator(outsiders))).sessionId

  expect(r.mine().chats).toEqual([mateWork])
  expect(r.host.isSessionTabVisible(mateWork)).toBe(false)
  expect(await r.hostChats()).toEqual([O, ownerWork, outsiderWork])

  // Another Slack app is no one's login, whatever account the cloud names beside it.
  const app = (
    await bots.open(
      { kind: 'bot', botId: TEAMMATE.botId },
      {
        key: { source: 'slack', externalId: 'T1:C1:B-app' },
        asker: ConnectorAsker.parse({
          userId: 'B-app',
          role: 'member',
          place: { kind: 'public_channel', id: 'C1' },
          text: 'deploy',
          context: [],
          app: true,
          viaAccount: TEAMMATE.accountId
        })
      }
    )
  ).sessionId
  expect(readBotConversationActsFor(r.runtime, app)?.actsFor).toEqual([
    expect.not.objectContaining({ viaAccount: expect.anything() })
  ])
  // A delivery the cloud stamped no asker on is someone Orca can't name; a memory source's, the owner's.
  const unnamed = (
    await bots.open(
      { kind: 'bot', botId: TEAMMATE.botId },
      { key: { source: 'slack', externalId: 'T1:C1:none' } }
    )
  ).sessionId
  const memory = (
    await bots.open(
      { kind: 'bot', botId: TEAMMATE.botId },
      { key: { source: 'slack', externalId: 'T1:C1:memory' }, memorySource: 'channel-digest' }
    )
  ).sessionId
  expect(readBotConversationActsFor(r.runtime, unnamed)?.actsFor).toEqual([{ kind: 'unknown' }])
  expect(readBotConversationActsFor(r.runtime, memory)?.actsFor).toEqual([...OWNER_ACTS_FOR])
})
