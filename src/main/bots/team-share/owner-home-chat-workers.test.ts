// Every chat a person creates in an agent's Home is stamped, as it is created, with whom it acts
// for; so a worker it starts lands in that person's tabs. The owner's own: a New chat, a fork, a
// launch (the shortcut, a menu, a Quick Command, the CLI). A teammate's: theirs.
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { structuredAgentSessionCreateFingerprint } from '../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { OWNER_ACTS_FOR } from '../../../shared/bots/bot-acts-for'
import { readBotConversationActsFor } from '../bot-conversation-acts-for'
import { seedFinishedTurn } from './seed-finished-turn.test-support'
import { sessionCreator, startWorker } from './home-worker-start.test-support'
import { C, O, rig, settleTeammateRig, stubUserData } from './teammate-tabs.test-support'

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
