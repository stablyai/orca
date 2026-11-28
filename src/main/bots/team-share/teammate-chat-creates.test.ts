// Every way a chat is created in a shared agent's Home names its tab's person before the chat exists,
// from its creator: a teammate's (or work a teammate's chat started) lands in their own list only, an
// unattributed one in no list, and the owner sees nothing of either. The owner's own chats and
// workers, and the bot's answers to outsiders, land in the owner's tabs as they always did.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { OWNER_ACTS_FOR, type BotRequestAsker } from '../../../shared/bots/bot-acts-for'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { startBotSession } from '../bot-chat-session'
import { createStructuredWorkerSessionForWorktree } from '../../runtime/rpc/methods/orchestration/worker/start/placement/worker-placement-topology'
import type { DispatchCreator } from '../../runtime/orchestration/db/dispatch-depth'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { publishChatTabInBackground } from '../../runtime/session-tabs/chat/background-chat-tab-publication'
import { savedIds } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { ownerUntouchedBy } from './owner-untouched-by.test-support'
import { workerTabPerson } from './chat-tab-person'
import { C, O, rig, settleTeammateRig, stubUserData, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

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

const bot = (r: Rig) => r.runtime.bots.list().find((entry) => entry.id === TEAMMATE.botId)!

const sessionCreator = (sessionId: string): DispatchCreator => {
  if (!isOrcaSessionId(sessionId)) {
    throw new Error(`not a session id: ${sessionId}`)
  }
  return { kind: 'session', orcaSessionId: sessionId }
}

/** A worker the way a dispatch places it: its Dispatch first, its tab person from that Run. */
async function startWorker(r: Rig, creator: DispatchCreator, worktreeId = r.workspace) {
  stubUserData()
  const db = r.runtime.getOrchestrationDb()
  const task = db.createTask({ runId: 'run_legacy_local', spec: `work-${randomUUID()}` })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `pending-${task.id}`,
    creator,
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const created = await createStructuredWorkerSessionForWorktree({
    runtime: r.runtime,
    worktreeId,
    agent: 'codex',
    dispatchId: dispatch.id,
    effects: [],
    person: workerTabPerson(r.runtime, r.runtime.bots.list(), dispatch, worktreeId)
  })
  // As the start binds its Dispatch to the worker it made.
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ?, assignee_pane_key = ? WHERE id = ?')
    .run(created.identity.handle, created.identity.paneKey, dispatch.id)
  return created.identity
}

const hostChatsOf = async (r: Rig, worktreeId: string) =>
  (await r.runtime.listMobileSessionTabs(worktreeId)).tabs.flatMap((tab) =>
    tab.type === 'agent-session' ? [tab.sessionId] : []
  )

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
    () => closeStructuredAgentSessionChild(worker.sessionId, { runtime: r.runtime }),
    { ends: true }
  )
  expect(r.mine().chats).toEqual([C])
  expect(r.mineSaved()).toEqual([C])

  await ownerUntouchedBy(r, () => publishChatTabInBackground(r.runtime, r.host, worker.sessionId))
  expect(r.mine().chats).toEqual([C, worker.sessionId])
  expect(r.host.isSessionTabVisible(worker.sessionId)).toBe(false)
})

it('places a Home worker started by a chat with no record in no one’s list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  stubUserData()
  // A Slack or GitHub thread's chat, as a wake starts it: background, its asker not yet recorded.
  const thread = await startBotSession(r.runtime, bot(r), { background: true })
  let worker = ''

  await ownerUntouchedBy(
    r,
    async () => {
      worker = (await startWorker(r, sessionCreator(thread))).sessionId
    },
    { dispatches: true }
  )

  expect(r.mine().chats).not.toContain(worker)
  expect(r.mineSaved()).not.toContain(worker)
  expect(await r.hostChats()).toEqual([O])
  expect(savedIds(r)).toEqual([O])
  expect(r.host.isSessionTabVisible(worker)).toBe(false)

  // Brought back, it still has no tab anywhere.
  await ownerUntouchedBy(r, () => publishChatTabInBackground(r.runtime, r.host, worker))
  expect(r.mine().chats).not.toContain(worker)
  expect(await r.hostChats()).toEqual([O])
})

it('places a Home worker a teammate’s chat elsewhere started in no one’s list', async () => {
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
  expect(r.mine().chats).not.toContain(worker)
  expect(r.host.isSessionTabVisible(worker)).toBe(false)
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
  const fromTerminal = (await startWorker(r, { kind: 'terminal', handle: 'term_owner' }, r.home))
    .sessionId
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
