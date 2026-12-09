// Every chat a person creates in an agent's Home is stamped, as it is created, with whom it acts
// for; so a worker it starts lands in that person's tabs. The owner's own: a New chat, a fork, a
// launch (the shortcut, a menu, a Quick Command, the CLI). A teammate's: theirs.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { structuredAgentSessionCreateFingerprint } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { computeAgentSessionPayloadFingerprint } from '../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { OWNER_ACTS_FOR } from '../../../shared/bots/bot-acts-for'
import { readBotConversationActsFor } from '../bot-conversation-acts-for'
import { seedFinishedTurn } from './seed-finished-turn.test-support'
import { sessionCreator, startWorker } from './home-worker-start.test-support'
import { C, O, rig, settleTeammateRig, stubUserData, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

type Rig = Awaited<ReturnType<typeof rig>>

/** The owner's fork of C, through the create handler as his window's Fork and /btw send it. */
async function ownerFork(r: Rig): Promise<string> {
  stubUserData()
  const throughItemId = await seedFinishedTurn(r, C)
  r.host.deps.adapter.copyConversation = async () => ({ sessionId: 'provider-copy' })
  const sessionId = randomUUID()
  const worktree = `id:${r.workspace}`
  const forkFrom = { sessionId: C, throughItemId }
  await r.call('owner-desk', 'agentSession.create', {
    envelope: {
      sessionId,
      clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
      expectedRuntimeFence: null,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({
        sessionId,
        worktree,
        agent: 'claude',
        forkFrom
      })
    },
    worktree,
    agent: 'claude',
    forkFrom
  })
  return sessionId
}

/** The owner's chat launch, as the new-agent shortcut, a menu, a Quick Command and the CLI send it. */
async function ownerLaunch(r: Rig): Promise<string> {
  stubUserData()
  const before = new Set(await r.hostChats())
  await r.send('owner-desk', 'agent.launch', {
    agent: 'codex',
    target: { kind: 'existing', worktree: `id:${r.workspace}` },
    surface: 'chat',
    operationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`
  })
  const launched = (await r.hostChats()).filter((id) => !before.has(id))
  expect(launched).toHaveLength(1)
  return launched[0]!
}

it('lands the workers of every chat the owner creates in his shared agent’s Home in his tabs', async () => {
  const r = await rig({
    chats: {
      [C]: {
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
  const created = await r.create('owner-desk')
  const forked = await ownerFork(r)
  const launched = await ownerLaunch(r)

  for (const chat of [created, forked, launched]) {
    expect(readBotConversationActsFor(r.runtime, chat)?.actsFor, chat).toEqual([...OWNER_ACTS_FOR])
    const worker = (await startWorker(r, sessionCreator(chat))).sessionId
    expect(r.runtime.getOrchestrationDb().wasBotChatCreatedForTask(chat)).toBe(false)
    expect(r.runtime.getOrchestrationDb().wasBotChatCreatedForTask(worker)).toBe(true)
    expect(await r.hostChats(), chat).toContain(worker)
    expect(r.host.isSessionTabVisible(worker), chat).toBe(true)
  }
  expect(r.mine().chats).toEqual([])
})

it('lands the workers of a chat a teammate creates in their Home in their own list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  const created = await r.create('mate-desk')

  const worker = (await startWorker(r, sessionCreator(created))).sessionId

  expect(r.mine().chats).toEqual([created, worker])
  expect(await r.hostChats()).toEqual([O])
  expect(r.host.isSessionTabVisible(worker)).toBe(false)
})

/** A chat attached at a location the caller names, as a phone's create and `agentSession.ensure`
 *  send it, signed as the client signs it. */
function attachAt(
  sessionId: string,
  workspaceId: string,
  expectedRuntimeFence: number | null = null
) {
  const fields = {
    location: { executionHostId: 'local', wslDistro: null, workspaceId, workspaceKind: 'folder' },
    provider: 'codex',
    agent: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
    runtimeKind: 'native',
    providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` }
  }
  const payloadFingerprint = computeAgentSessionPayloadFingerprint({
    method: 'agentSession.attach',
    sessionId,
    fields: { ...fields, expectedRuntimeFence }
  })
  return {
    envelope: {
      sessionId,
      clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
      expectedRuntimeFence,
      payloadFingerprint
    },
    ...fields
  }
}

it('stamps a teammate’s chat attached at a location they name, so its workers land in their list', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  stubUserData()

  for (const method of ['agentSession.create', 'agentSession.ensure']) {
    const chat = randomUUID()
    // The rig runs no agent, so the attach ends refused once its chat is founded; the chat stays.
    await r.call('mate-desk', method, attachAt(chat, r.workspace))
    expect(r.host.deps.store.getRecord(chat)?.location.workspaceId, method).toBe(r.workspace)
    expect(readBotConversationActsFor(r.runtime, chat)?.actsFor, method).toMatchObject([
      { kind: 'person', source: 'orca', userId: TEAMMATE.accountId }
    ])
    expect(r.host.isSessionTabVisible(chat), method).toBe(false)
    const worker = (await startWorker(r, sessionCreator(chat))).sessionId
    expect(r.mine().chats, method).toContain(worker)
    expect(await r.hostChats(), method).toEqual([O])
  }
})

it('never stamps an owner’s old Home chat a teammate attaches to, so its workers stay his', async () => {
  const r = await rig()
  await r.reveal('owner-desk', O)
  stubUserData()
  const worktree = `id:${r.workspace}`

  // O has no record (it predates stamping); each call names it, and each is refused or attaches.
  await r.call('mate-desk', 'agentSession.ensure', attachAt(O, r.workspace))
  await r.call('mate-desk', 'agentSession.create', attachAt(O, r.workspace))
  await r.call('mate-desk', 'agentSession.create', {
    envelope: {
      sessionId: O,
      clientOperationId: `${Date.now()}-${randomUUID().replaceAll('-', '')}`,
      expectedRuntimeFence: null,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({
        sessionId: O,
        worktree,
        agent: 'codex'
      })
    },
    worktree,
    agent: 'codex'
  })

  expect(readBotConversationActsFor(r.runtime, O)).toBeUndefined()
  // A fenced call founds nothing, so it stamps nothing, even for a chat that is not there yet.
  const unfounded = randomUUID()
  await r.call('mate-desk', 'agentSession.ensure', attachAt(unfounded, r.workspace, 1))
  expect(readBotConversationActsFor(r.runtime, unfounded)).toBeUndefined()
  const worker = (await startWorker(r, sessionCreator(O))).sessionId
  expect(await r.hostChats()).toContain(worker)
  expect(r.host.isSessionTabVisible(worker)).toBe(true)
  expect(r.mine().chats).not.toContain(worker)
})
