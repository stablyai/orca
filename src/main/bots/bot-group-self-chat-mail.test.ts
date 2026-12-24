import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../shared/bots/bot-group'
import { startsBotGroupRequest } from '../../shared/bots/bot-group-schema'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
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
vi.mock('./bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, id: string) =>
    id === HOME || id === ALICE_CHAT ? { id: 'bot-0', shares: [ALICE_SHARE] } : { id: 'bot-1' }
}))

// Kept beside the follow-up suite: that file is at the test line cap after main's reply coverage.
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
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    listAutomationRuns: () => [],
    bots,
    notifyBotGroupsChanged: () => {}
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
  runId = db.createRun({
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

describe("a bot's request from its other chats to its own room seat", () => {
  const request = (fromBotId: string) => {
    const record = { fromBotId, fromBotName: fromBotId, toBotId: 'bot-0' }
    const admitted = db.admitBotRequest({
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
  const reserve = (groups: BotGroupRuntime, messageId: string, operationId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: SESSION,
      operationId,
      body: { from: { orchestration: { message: 'mail-notice', messages: [{ messageId }] } } }
    } as never)

  it("starts a request of its own, authored by the bot, never the owner; another bot's is refused", () => {
    const groups = room()
    reserve(groups, request('bot-0'), 'op-chat')
    const line = groups.store.operationMessage('op-chat')!
    expect(line).toMatchObject({
      author: { kind: 'bot', id: 'bot-0' },
      fromChat: true,
      text: expect.stringMatching(/ followed up from another of its chats: Notes are in$/)
    })
    expect(startsBotGroupRequest(line)).toBe(true)
    expect(() => reserve(groups, request('bot-1'), 'op-other')).toThrow(
      'This mail is outside the active group request; it was not delivered.'
    )
  })

  it("carries a reply on the bot's own request thread, but not a reply on another bot's", () => {
    const groups = room()
    const reply = (threadId: string, from = `orca_session_id:${HOME}`) =>
      db.insertMessage({
        from,
        to: `orca_session_id:${SESSION}`,
        subject: 'More detail',
        body: 'b',
        threadId,
        runId
      })
    const own = reply(request('bot-0'))
    reserve(groups, own.id, 'op-reply')
    expect(groups.store.operationMessage('op-reply')).toMatchObject({ fromChat: true })
    const refused = 'This mail is outside the active group request; it was not delivered.'
    expect(() => reserve(groups, reply(request('bot-1')).id, 'op-other-reply')).toThrow(refused)
    // Another sender naming the bot's own thread is not the bot's other chat.
    const forged = reply(request('bot-0'), 'orca_session_id:stranger')
    expect(() => reserve(groups, forged.id, 'op-forged')).toThrow(refused)
    // Nor is a teammate's chat of the same shared bot.
    db.recordBotConversationActsFor(ALICE_CHAT, {
      actsFor: [
        {
          kind: 'person',
          source: 'orca',
          userId: 'acct-alice',
          name: 'Alice',
          workspaceId: null,
          role: 'member'
        }
      ]
    })
    const teammate = reply(request('bot-0'), `orca_session_id:${ALICE_CHAT}`)
    expect(() => reserve(groups, teammate.id, 'op-teammate')).toThrow(refused)
  })
})
