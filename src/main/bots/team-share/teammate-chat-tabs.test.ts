// A teammate's chat tabs live in their own workspace in a shared agent's Home: each open, close and
// rename there leaves the owner's window, chat tabs and the chat's host tab row as they were, and a
// running chat keeps running. Through the real dispatcher, runtime, chat host and record store.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { structuredAgentSessionCreateFingerprint } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  physicalReload,
  savedIds
} from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { sessionTabPlaceCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { showBotSessionTab } from '../bot-session-tab-show'
import { closeFinishedBotChat } from '../bot-finished-chat-close'
import { botChatTakingMail } from '../../runtime/rpc/methods/bots-chat-reach'
import { deliverPeerMailToBot } from '../../runtime/rpc/methods/orchestration/federation/peer-mail-bot-delivery'
import { teammateTabListKey } from './teammate-rules'
import { ownerUntouchedBy } from './owner-untouched-by.test-support'
import { seedFinishedTurn } from './seed-finished-turn.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  B,
  C,
  O,
  rig,
  settleTeammateRig,
  stubUserData,
  TEAMMATE
} from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

const closes = {
  'session.tabs.close': (r: Rig, sessionId: string) => r.closeMine(sessionId),
  'agentSession.close': (r: Rig, sessionId: string) =>
    r.call('mate-desk', 'agentSession.close', { sessionId })
}

for (const [method, close] of Object.entries(closes)) {
  it(`${method}: closes a shared chat the owner also has open in the teammate’s list alone`, async () => {
    const r = await rig()
    await r.reveal('owner-desk', C)
    await r.reveal('mate-desk', C)
    await r.reveal('mate-desk', B)
    expect(r.mine().chats).toEqual([C, B])

    await ownerUntouchedBy(r, () => close(r, C))

    expect(r.mine().chats).toEqual([B])
    expect(r.mineSaved()).toEqual([B])
    expect(await r.hostChats()).toEqual([C])
    expect(r.host.isSessionTabVisible(C)).toBe(true)
  })

  it(`${method}: ends a finished chat a teammate closes in their own list when nobody else holds it`, async () => {
    const r = await rig()
    await r.reveal('owner-desk', O)
    const chat = await r.create('mate-desk')
    await r.host.deps.store.setUserConversationName(chat, 'Sprint Plan', 'rename')
    expect(r.host.deps.store.isSessionInBackground(chat)).toBe(true)

    await ownerUntouchedBy(r, () => close(r, chat), { ends: true })

    expect(r.mine().chats).toEqual([])
    expect(r.mineSaved()).toEqual([])
    expect(r.host.hasSession(chat)).toBe(false)
    expect(r.host.deps.store.isSessionInBackground(chat)).toBe(false)
    expect(sessionTabPlaceCheck(readAgentSessionRecordStore()!)(chat)).toBe('closed')
  })
}

it('delivers mail to a finished teammate chat after closing and reopening it with bots.chats.open', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.runtime.ensureStructuredAgentSessionHost()
  const chat = await r.create('mate-desk')
  await r.host.deps.store.setUserConversationName(chat, 'Sprint Plan', 'rename')
  const agent = r.runtime.bots.list()[0]!

  await ownerUntouchedBy(r, () => r.closeMine(chat), { ends: true })
  expect(r.host.deps.store.isSessionInBackground(chat)).toBe(false)
  expect(await botChatTakingMail(r.runtime, agent, chat)).toBeNull()

  await ownerUntouchedBy(r, () =>
    r.call('owner-desk', 'bots.chats.open', { bot: agent.name, chatId: chat, focus: false })
  )
  expect(r.mine().chats).toEqual([chat])
  expect(r.host.isSessionTabVisible(chat)).toBe(false)
  expect(r.host.deps.store.isSessionInBackground(chat)).toBe(true)
  expect(await botChatTakingMail(r.runtime, agent, chat)).toMatchObject({ sessionId: chat })

  vi.spyOn(r.runtime.bots, 'enabled').mockReturnValue(true)
  const messageId = 'msg_000000000901'
  expect(
    await deliverPeerMailToBot(
      r.runtime,
      {
        conversationId: 'peerconv_000000000901',
        messageId,
        to: `bot:${agent.name}`,
        senderLabel: 'Mate helper',
        subject: 'Follow-up after reopen',
        type: 'question',
        chat,
        askers: [{ kind: 'owner' }]
      },
      'peer-fingerprint-mate',
      undefined,
      TEAMMATE
    )
  ).toBe('delivered')
  expect(r.runtime.getOrchestrationDb().getMessageById(messageId)?.to_handle).toBe(
    `orca_session_id:${chat}`
  )
})

it('reports false from closeFinishedBotChat when clearing a teammate chat background hold fails', async () => {
  const r = await rig()
  const chat = await r.create('mate-desk')
  await r.host.deps.store.setUserConversationName(chat, 'Sprint Plan', 'rename')
  await r.runtime.closeChatTabs({ people: [teammateTabListKey(TEAMMATE)], sessionId: chat })
  vi.spyOn(r.host, 'setSessionTabVisibility').mockRejectedValueOnce(new Error('disk full'))

  expect(await closeFinishedBotChat(r.runtime, TEAMMATE.botId, chat, 'user')).toBe(false)
  expect(r.host.deps.store.isSessionInBackground(chat)).toBe(true)
})

it('keeps the owner’s own close of the shared chat as it is: the chat runs on', async () => {
  const r = await rig()
  await r.reveal('owner-desk', C)
  await r.reveal('mate-desk', C)
  const stops = vi.spyOn(r.host, 'close')

  await r.call('owner-desk', 'agentSession.close', { sessionId: C })
  await chatTabCommandsSettled()

  expect(stops).not.toHaveBeenCalled()
  expect(await r.hostChats()).toEqual([])
  expect(r.mine().chats).toEqual([C])
})

it('refuses a lifecycle close of a teammate’s chat, which names no terminal, as for the owner', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)

  let reply: unknown
  await ownerUntouchedBy(r, async () => {
    reply = await r.closeMine(C, { expectedTerminalHandle: 'term_any' })
  })

  expect(reply).toMatchObject({ refused: true, refusalReason: 'stale-terminal' })
  expect(r.mine().chats).toEqual([C])
})

it('opens the owner’s chat in a teammate’s list without moving the owner’s tab or its host row', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)

  await ownerUntouchedBy(r, () => r.reveal('mate-desk', O))
  await ownerUntouchedBy(r, () => showBotSessionTab(r.runtime, r.runtime.bots.list()[0]!, C))

  expect(r.mine().chats).toEqual([O, C])
  expect(r.host.isSessionTabVisible(O)).toBe(true)
  expect(r.host.isSessionTabVisible(C)).toBe(false)
})

it('retitles a teammate’s rows on a rename, leaving the owner’s list as it was', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  const titles = () =>
    r.runtime['toMobileSessionTabsResult'](
      r.runtime['mobileSessionTabsByWorktree'].get(r.listOf())!
    ).tabs.map((tab) => tab.title)

  await ownerUntouchedBy(r, async () => {
    await r.host.deps.store.setUserConversationName(C, 'Sprint Plan', 'rename')
    r.runtime.refreshStructuredConversationTabTitle(r.workspace, C)
  })

  expect(titles()).toEqual(['Sprint Plan'])
  // A save of their workspace re-reads its saved titles; the name holds.
  await r.reveal('mate-desk', B)
  await chatTabCommandsSettled()
  expect(titles()[0]).toBe('Sprint Plan')
})

it('restores a teammate’s chats into their own list after a restart, never into the owner’s', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)

  const fresh = await rig({ opened: await physicalReload(r) })

  expect(fresh.mine().chats).toEqual([C, B])
  expect(await fresh.hostChats()).toEqual([O])
  expect([B, C].filter((id) => fresh.host.isSessionTabVisible(id))).toEqual([])
})

const Opened = z.object({ sessionId: z.string() })

it('opens a teammate’s Home Chat in their own list, its host tab row left unset', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  stubUserData()
  let home = ''

  await ownerUntouchedBy(r, async () => {
    home = Opened.parse(
      await r.call('mate-desk', 'bots.chat.open', { botId: TEAMMATE.botId })
    ).sessionId
    await r.reveal('mate-desk', home)
  })

  expect(r.mine().chats).toEqual([home])
  expect(r.host.isSessionTabVisible(home)).toBe(false)
})

it('replaces a teammate’s Home Chat in their own list alone, the owner’s open tab of it kept', async () => {
  const r = await rig()
  stubUserData()
  const home = Opened.parse(
    await r.call('mate-desk', 'bots.chat.open', { botId: TEAMMATE.botId })
  ).sessionId
  await r.reveal('mate-desk', home)
  // The owner opened the teammate's Home Chat in his own tabs.
  await r.reveal('owner-desk', home)
  let reset = ''

  await ownerUntouchedBy(
    r,
    async () => {
      reset = Opened.parse(
        await r.call('mate-desk', 'bots.chat.reset', { botId: TEAMMATE.botId })
      ).sessionId
    },
    { ends: true }
  )

  expect(reset).not.toBe(home)
  expect(r.host.isSessionTabVisible(home)).toBe(true)
  expect(await r.hostChats()).toEqual([home])
  expect(r.mine().chats).not.toContain(home)
})

it('closes a deleted chat in a teammate’s list, the owner’s list left as it was', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)

  await ownerUntouchedBy(
    r,
    async () => {
      expect(await r.call('mate-desk', 'agentSession.delete', { sessionId: C })).toMatchObject({
        outcome: 'deleted'
      })
    },
    { ends: true }
  )

  expect(r.mine().chats).toEqual([B])
  expect(r.mineSaved()).toEqual([B])
})

it('restores a teammate’s chats with nothing sent to the owner and his saved layout unchanged', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })

  await ownerUntouchedBy(fresh, () => fresh.runtime.restoreStructuredAgentSessionTabs())

  expect(fresh.mine().chats).toEqual([C, B])
  expect(await fresh.hostChats()).toEqual([])
})

// The real fork: create handler, fork intent, the fork's admission against the source's journal,
// founding and its tab. Only the agent's own copy of its conversation is stood in for.
it('opens a teammate’s fork in their own list, placed and titled by its source, its host row unset', async () => {
  const r = await rig({
    chats: {
      [C]: {
        conversationName: 'Release',
        provider: 'claude',
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: '',
          workspaceKind: 'folder'
        }
      }
    }
  })
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  stubUserData()
  const throughItemId = await seedFinishedTurn(r, C)
  r.host.deps.adapter.copyConversation = async () => ({ sessionId: 'provider-copy' })
  const sessionId = randomUUID()
  const where = `id:${r.workspace}`
  const forkFrom = { sessionId: C, throughItemId }
  let reply: unknown

  await ownerUntouchedBy(r, async () => {
    reply = await r.call('mate-desk', 'agentSession.create', {
      envelope: {
        sessionId,
        clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
        expectedRuntimeFence: null,
        payloadFingerprint: structuredAgentSessionCreateFingerprint({
          sessionId,
          worktree: where,
          agent: 'claude',
          forkFrom
        })
      },
      worktree: where,
      agent: 'claude',
      forkFrom,
      tabPlacement: { afterTabId: `agent-session:${C}` }
    })
  })

  expect(reply).toMatchObject({ ok: true })
  expect(r.host.deps.store.getRecord(sessionId)?.forkedFrom).toMatchObject({
    sessionId: C,
    itemId: throughItemId
  })
  // Placed after its source, live and saved.
  expect(r.mine().order).toEqual([C, sessionId, B])
  expect(r.mineSaved()).toEqual([C, sessionId, B])
  expect(r.host.isSessionTabVisible(sessionId)).toBe(false)
  const row = r.runtime['toMobileSessionTabsResult'](
    r.runtime['mobileSessionTabsByWorktree'].get(r.listOf())!
  ).tabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === sessionId)
  expect(row).toMatchObject({ title: 'Release', forked: true })
})

it('titles a teammate’s fork by its source and retitles it when the source is renamed', async () => {
  const F = 'chat-f-fork'
  // An older build's fork of C, saved under "<source> fork"; it reads as its source's name.
  const r = await rig({
    chats: {
      [C]: { conversationName: 'Release' },
      [F]: {
        conversationName: 'Release fork',
        forkedFrom: { sessionId: C, itemId: 'item-1', childBoundary: { kind: 'start' } }
      }
    }
  })
  await r.reveal('owner-desk', O)
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', F)
  const rows = () =>
    r.runtime['toMobileSessionTabsResult'](
      r.runtime['mobileSessionTabsByWorktree'].get(r.listOf())!
    ).tabs.map((tab) => ({ title: tab.title, forked: 'forked' in tab ? tab.forked : undefined }))
  expect(rows()).toEqual([
    { title: 'Release', forked: undefined },
    { title: 'Release', forked: true }
  ])

  await ownerUntouchedBy(r, async () => {
    await r.host.deps.store.setUserConversationName(C, 'Sprint Plan', 'rename')
    r.runtime.refreshStructuredConversationTabTitle(r.workspace, C)
  })

  // The source moved off the name the fork was saved under, so the fork keeps its own: the rows
  // the list holds and sends are retitled, not only those read afresh.
  const stored = r.runtime['mobileSessionTabsByWorktree']
    .get(r.listOf())!
    .tabs.map((tab) => ({ title: tab.title, forked: 'forked' in tab ? tab.forked : undefined }))
  expect(stored).toEqual(rows())
  expect(rows()).toEqual([
    { title: 'Sprint Plan', forked: undefined },
    { title: 'Release fork', forked: true }
  ])
})

it('keeps a teammate’s create out of the owner’s tabs when it is the first call after a start', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })

  const created = await fresh.create('mate-desk')
  await fresh.runtime.restoreStructuredAgentSessionTabs()
  await chatTabCommandsSettled()

  expect(fresh.mine().chats).toEqual([created])
  expect(await fresh.hostChats()).toEqual([O])
  expect(savedIds(fresh)).toEqual([O])
  expect(fresh.host.isSessionTabVisible(created)).toBe(false)
})

it('keeps a teammate’s chat closed after a start when the close comes before the restore', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })

  await fresh.closeMine(C)
  await fresh.runtime.restoreStructuredAgentSessionTabs()
  await chatTabCommandsSettled()

  expect(fresh.mine().chats).toEqual([B])
  expect(fresh.mineSaved()).toEqual([B])
})

it('keeps a chat closed when its save lands after the restore, as under a main-owned layout', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })
  // Saves land later, in order, as main's layout queue applies them.
  const save = fresh.runtime['changeWindowlessChatTabs'].bind(fresh.runtime)
  const held: (() => Promise<void>)[] = []
  fresh.runtime['changeWindowlessChatTabs'] = (...args) =>
    new Promise<void>((resolve) => held.push(() => save(...args).then(resolve)))

  const closing = fresh.call('mate-desk', 'agentSession.close', { sessionId: C })
  await vi.waitFor(() => expect(held).toHaveLength(1))
  await fresh.runtime.restoreStructuredAgentSessionTabs()
  expect(fresh.mine().chats).toEqual([B])
  for (const land of held.splice(0)) {
    await land()
  }
  await closing

  expect(fresh.mine().chats).toEqual([B])
  expect(fresh.mineSaved()).toEqual([B])
})

it('places a teammate’s create where asked while its save has not landed', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  // Saves land later, in order, as main's layout queue applies them.
  const save = r.runtime['changeWindowlessChatTabs'].bind(r.runtime)
  const held: (() => Promise<void>)[] = []
  r.runtime['changeWindowlessChatTabs'] = (...args) =>
    new Promise<void>((resolve) => held.push(() => save(...args).then(resolve)))

  const creating = r.create('mate-desk', undefined, { afterTabId: `agent-session:${C}` })
  await vi.waitFor(() => expect(held).toHaveLength(1))
  expect(r.mine().order).toEqual([C, expect.any(String), B])
  for (const land of held.splice(0)) {
    await land()
  }
  const created = await creating

  expect(r.mine().order).toEqual([C, created, B])
  expect(r.mineSaved()).toEqual([C, created, B])
})

it('keeps a teammate’s chat closed when the close comes before the chat host is up', async () => {
  const r = await rig()
  await r.reveal('mate-desk', C)
  await r.reveal('mate-desk', B)
  const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })
  const save = fresh.runtime['changeWindowlessChatTabs'].bind(fresh.runtime)
  const held: (() => Promise<void>)[] = []
  fresh.runtime['changeWindowlessChatTabs'] = (...args) =>
    new Promise<void>((resolve) => held.push(() => save(...args).then(resolve)))

  setStructuredAgentSessionHost(null)
  const closing = fresh.closeMine(C)
  setStructuredAgentSessionHost(fresh.host)
  await vi.waitFor(() => expect(held).toHaveLength(1))
  // The close's save has not landed: the list goes live without the closed chat.
  await fresh.runtime.restoreStructuredAgentSessionTabs()
  expect(fresh.mine().chats).toEqual([B])
  for (const land of held.splice(0)) {
    await land()
  }
  await closing

  expect(fresh.mine().chats).toEqual([B])
  expect(fresh.mineSaved()).toEqual([B])
})
