import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { startsBotGroupRequest, type BotGroupPeerScope } from '#shared/bots/groups/bot-group-schema'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { narrowGroupMailBatch, reserveGroupMailTurn } from './bot-group-peer-requests'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'

const { HOME, ALICE_CHAT, ALICE_SHARE } = vi.hoisted(() => ({
  HOME: '00000000-0000-4000-8000-000000000001',
  ALICE_CHAT: '00000000-0000-4000-8000-000000000002',
  ALICE_SHARE: {
    kind: 'account',
    shareId: 'share-alice',
    accountId: 'acct-alice',
    name: 'Alice',
    email: 'alice@example.com',
    addedAt: 1,
    acceptedAt: 2
  }
}))
vi.mock('../chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, id: string) =>
    id === HOME || id === ALICE_CHAT ? { id: 'bot-0', shares: [ALICE_SHARE] } : { id: 'bot-1' }
}))

const SESSION = 'bot-group-member-scout'

let directory: string
let db: OrchestrationDb
let runId: string

function open() {
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const bots = {
    assertEnabled: () => {},
    list: () => [
      { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
      { id: 'bot-1', name: 'Writer', avatar: null, agent: 'claude' }
    ]
  }
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: bots
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDb: () => db
      },
      commands: { automations: { listRuns: () => [] } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room reads only the runtime ports above.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  return { store: groups.store, groups }
}

function room() {
  const { store, groups } = open()
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: 'bot-0', sessionId: SESSION }],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  store.append({
    id: 'post-1',
    groupId: group.id,
    author: { kind: 'owner' },
    text: 'Ship it',
    createdAt: 0,
    turns: [
      {
        botId: 'bot-0',
        botName: 'Scout',
        avatar: null,
        agent: 'claude',
        sessionId: SESSION,
        operationId: 'op-1'
      }
    ]
  })
  runId = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  return groups
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-room-self-chat-'))
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it.each(['question', 'handoff'] as const)(
  'keeps a Home Chat answer to a room %s on its original request, even across Stop',
  (purpose) => {
    const groups = room()
    const { store } = groups
    const record = { fromBotId: 'bot-0', fromBotName: 'Scout', toBotId: 'bot-0', purpose, depth: 1 }
    const admitted = db.botRequests.admitBotRequest({
      ...record,
      rootKey: 'send:seat',
      record: JSON.stringify({
        ...record,
        askedInRoom: {
          id: 'room-1',
          rootRequestId: 'post-1',
          rootSequence: 1,
          sourceSessionId: SESSION,
          targetSessionId: SESSION
        }
      }),
      message: {
        runId,
        from: `orca_session_id:${SESSION}`,
        to: `orca_session_id:${HOME}`,
        subject: 'Check the release',
        threadId: 'older-thread',
        type: purpose
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error('Request not admitted')
    }
    const { message } = admitted
    groups.noteMailed({ operationId: 'op-1' }, 'bot-0', message.id)
    const answer = () =>
      db.messages.insertMessage({
        runId,
        from: message.to_handle,
        to: message.from_handle,
        subject: 'Ready',
        threadId: 'older-thread',
        replyTo: message.id
      })
    const reply = answer()
    expect(narrowGroupMailBatch(groups, SESSION, [reply]).messages).toEqual([reply])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      operationId: 'op-answer',
      body: {
        from: { orchestration: { message: 'mail-notice', messages: [{ messageId: reply.id }] } }
      }
    } as never)
    const line = store.operationMessage('op-answer')
    const group = store.get('room-1')
    store.put({
      ...group,
      members: [{ botId: 'bot-0', sessionId: SESSION, stoppedThroughSequence: 1 }]
    })
    const late = answer()
    expect
      .soft(narrowGroupMailBatch(groups, SESSION, [late]))
      .toEqual({ messages: [], ended: [late.id] })
    expect(line).toMatchObject({
      rootRequestId: 'post-1',
      rootSequence: 1,
      parentOperationIds: ['op-1']
    })
  }
)

describe('a peer answer inside an older mail thread', () => {
  const docs = 'bot-group-member-docs'
  const scope: BotGroupPeerScope = {
    id: 'room-1',
    rootRequestId: 'post-1',
    rootSequence: 1,
    sourceSessionId: SESSION,
    targetSessionId: docs
  }

  function peerRoom() {
    const groups = room()
    const group = groups.store.get('room-1')
    groups.store.put({
      ...group,
      members: [...group.members, { botId: 'bot-1', sessionId: docs }]
    })
    return groups
  }

  function ask(group?: BotGroupPeerScope, threadId?: string) {
    const record = { fromBotId: 'bot-0', toBotId: 'bot-1', purpose: 'question' as const, depth: 1 }
    const admitted = db.botRequests.admitBotRequest({
      ...record,
      rootKey: 'send:docs',
      record: JSON.stringify({ ...record, fromBotName: 'Scout', toBotName: 'Docs', group }),
      message: {
        runId,
        from: `orca_session_id:${SESSION}`,
        to: `orca_session_id:${group?.targetSessionId ?? docs}`,
        subject: 'Check the release notes',
        type: 'question',
        threadId
      }
    })
    if (admitted.kind !== 'sent') {
      throw new Error('Request not admitted')
    }
    return admitted.message
  }

  function answer(request: ReturnType<typeof ask>) {
    return db.messages.insertMessage({
      runId,
      from: request.to_handle,
      to: `orca_session_id:${SESSION}`,
      subject: 'Ready',
      threadId: request.thread_id ?? request.id,
      replyTo: request.id,
      payload: JSON.stringify({ requestId: request.id, botAnswer: { answers: 'Release notes' } })
    })
  }

  it('keeps the scoped opener when the replied request is unscoped', () => {
    const groups = peerRoom()
    const opener = ask(scope)
    const reply = answer(ask(undefined, opener.id))
    expect(narrowGroupMailBatch(groups, SESSION, [reply])).toEqual({ messages: [reply], ended: [] })
  })

  it('delivers Docs’ answer to a scoped question inside an unscoped thread', () => {
    const groups = peerRoom()
    const question = ask(scope, homeRequest('bot-0'))
    const reply = answer(question)
    expect(narrowGroupMailBatch(groups, SESSION, [reply])).toEqual({ messages: [reply], ended: [] })
  })

  it('keeps the newer peer answer live after Stop ends the scoped opener', () => {
    const groups = peerRoom()
    const opener = ask(scope)
    const group = groups.store.get('room-1')
    groups.store.put({
      ...group,
      members: group.members.map((member) =>
        member.sessionId === SESSION ? { ...member, stoppedThroughSequence: 1 } : member
      )
    })
    groups.store.append({
      id: 'post-2',
      groupId: group.id,
      author: { kind: 'owner' },
      text: 'Check the new notes',
      createdAt: 1,
      turns: []
    })
    const question = ask({ ...scope, rootRequestId: 'post-2', rootSequence: 2 }, opener.id)
    const late = answer(opener)
    const reply = answer(question)
    expect(narrowGroupMailBatch(groups, SESSION, [late, reply])).toEqual({
      messages: [reply],
      ended: [late.id]
    })
  })

  it('ends a foreign room answer rather than falling back to a live opener', () => {
    const groups = peerRoom()
    const opener = ask(scope)
    const reply = answer(ask({ ...scope, id: 'room-2' }, opener.id))
    expect(narrowGroupMailBatch(groups, SESSION, [reply])).toEqual({
      messages: [],
      ended: [reply.id]
    })
  })

  it('ends an answer from a member absent from the room', () => {
    const groups = peerRoom()
    const opener = ask(scope)
    const reply = answer(ask({ ...scope, targetSessionId: 'bot-group-member-left' }, opener.id))
    expect(narrowGroupMailBatch(groups, SESSION, [reply])).toEqual({
      messages: [],
      ended: [reply.id]
    })
  })
})

function homeRequest(fromBotId: string) {
  const record = { fromBotId, fromBotName: fromBotId, toBotId: 'bot-0' }
  const admitted = db.botRequests.admitBotRequest({
    rootKey: `send:${fromBotId}`,
    fromBotId,
    toBotId: 'bot-0',
    purpose: 'handoff',
    depth: 1,
    record: JSON.stringify({ ...record, purpose: 'handoff' }),
    message: {
      from: `orca_session_id:${HOME}`,
      to: `orca_session_id:${SESSION}`,
      subject: 'Notes are in',
      type: 'handoff',
      runId
    }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  return admitted.message.id
}

describe("a bot's request from its other chats to its own room seat", () => {
  const reserve = (groups: BotGroupRuntime, messageId: string, operationId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      operationId,
      body: { from: { orchestration: { message: 'mail-notice', messages: [{ messageId }] } } }
    } as never)

  it("starts a request of its own, authored by the bot, never the owner; another bot's is refused", () => {
    const groups = room()
    reserve(groups, homeRequest('bot-0'), 'op-chat')
    const line = groups.store.operationMessage('op-chat')!
    expect(line).toMatchObject({
      author: { kind: 'bot', id: 'bot-0' },
      fromChat: true,
      text: expect.stringMatching(/ followed up from another of its chats: Notes are in$/)
    })
    expect(startsBotGroupRequest(line)).toBe(true)
    expect(() => reserve(groups, homeRequest('bot-1'), 'op-other')).toThrow(
      'This mail is outside the active group request; it was not delivered.'
    )
  })
})
