import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  botGroupTurnOperation,
  indexBotGroupJournal,
  withBotGroupTurnAnswer,
  type BotGroupTurn
} from '../../shared/bots/bot-group'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexProviderHandle } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  codexAcceptedSend,
  codexTurnLifecycleIdentity
} from '../codex/structured/journal/codex-structured-journal-translation-turns'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { completedGroupReplies } from './bot-group-completed-replies'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { mailTurnRan } from './bot-group-mail-root'
import { removeBotFromGroups } from './bot-group-membership'
import { saveGroupPeerAnswer } from './bot-group-peer-answer'
import { runtimeBotGroups } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'

const journals = createTrackedJournalOpener()
let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-room-wake-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await journals.closeAll()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it('settles only the opener’s room reply when two item wakes join it, then settles the next wake’s own turn', async () => {
  const sessionId = 'bot-group-member-scout'
  const member = { botId: 'scout', sessionId }
  const atlas = {
    operationId: 'atlas-original',
    botId: 'atlas',
    botName: 'Atlas',
    avatar: null,
    agent: 'codex',
    sessionId: 'bot-group-member-atlas'
  } satisfies BotGroupTurn
  const openJournal = () =>
    journals.open({
      stateDirectory: directory,
      identity: {
        sessionId,
        workspaceId: 'workspace',
        hostId: 'local',
        agent: 'codex',
        providerHandle: codexProviderHandle('thread')
      }
    })
  let journal = await openJournal()
  const handoffRead = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the room reads the installed journal and publishes revocation here.
  setStructuredAgentSessionHost({
    journalReads: async (id: string) =>
      id === atlas.sessionId
        ? {
            operationWindow: async () => ({ snapshot: { items: [], submissions: [] } }),
            operationSent: async () => {
              handoffRead.resolve()
              return true
            }
          }
        : journal.reads,
    publishBackgroundTasks: () => {}
  } as never)
  const turnOf = (id: string) => codexTurnLifecycleIdentity(sessionId, id)
  const turnA = turnOf('turn-a')
  const turnB = turnOf('turn-b')
  const firstTurn = agentJournalItemKey(turnA)
  const secondTurn = agentJournalItemKey(turnB)
  const send = async (clientMessageId: string, turnId: string, scopedTo?: string) => {
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: clientMessageId }]
    }
    await journal.appendSubmission({
      clientMessageId,
      body,
      payloadFingerprint: agentSessionSendBodyFingerprint(sessionId, body),
      fence: 1,
      origin: 'client',
      source: { kind: 'agent' },
      handoverRecorded: true
    })
    await journal.resolveDispatch({
      clientMessageId,
      fence: 1,
      state: 'pending',
      turnScope: scopedTo
        ? { kind: 'turn', turnItemId: agentJournalItemKey(turnOf(scopedTo)) }
        : { kind: 'thread' }
    })
    await journal.resolveDispatch({
      clientMessageId,
      fence: 1,
      state: 'accepted',
      ...codexAcceptedSend(
        sessionId,
        { provider: 'codex', threadId: 'thread', turnId, ordinal: 1 },
        scopedTo === turnId ? 'steer' : 'start'
      )
    })
  }
  const turn = (turnId: string, opener: string, state: 'running' | 'completed') =>
    journal.appendItem(
      turnOf(turnId),
      {
        kind: 'turn',
        turnId,
        state,
        userItemId: agentJournalSubmissionKey(opener),
        ...(state === 'completed' && { outcome: 'success' })
      },
      { fence: 1, turnScope: { kind: 'thread' } }
    )
  const groupId = 'room'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: room settlement only requires the stores, host and bot list here.
  const roomRuntime = {
    getOrchestrationDb: () => db,
    bots: { list: () => [{ id: 'atlas', name: 'Atlas', avatar: null, agent: 'codex' }] },
    ensureStructuredAgentSessionHost: async () => {},
    notifyBotGroupsChanged: () => {}
  } as never
  const groups = runtimeBotGroups(roomRuntime)
  groups.store.put({
    id: groupId,
    name: 'Release room',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [member, { botId: atlas.botId, sessionId: atlas.sessionId }],
    replyMode: { kind: 'all' }
  })
  const post = (operationId: string, itemMail = false) =>
    groups.store.append({
      id: operationId,
      groupId,
      createdAt: 0,
      author: itemMail ? { kind: 'bot', id: 'scout', name: 'Scout' } : { kind: 'owner' },
      text: itemMail ? 'Scout read its item updates' : 'Review the release notes',
      ...(itemMail ? { fromItems: true } : {}),
      turns: [
        { ...member, operationId, botName: 'Scout', agent: 'codex', avatar: null },
        ...(operationId === 'wake-1' ? [atlas] : [])
      ]
    })
  const finish = async (turnId: string, operationId: string, text: string) => {
    const turnItemId = agentJournalItemKey(turnOf(turnId))
    await journal.appendItem(
      { provider: 'codex', threadId: 'thread', turnId, ordinal: 42 },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: { kind: 'turn', turnItemId }, fence: 1 }
    )
    await turn(turnId, operationId, 'completed')
    await noteBotGroupMemberReply(roomRuntime, sessionId, turnId)
  }
  const replies = () => completedGroupReplies(groups, groups.store.messages(groupId, 10))
  const saved = (operationId: string) => groups.store.message(operationId)?.turns[0]
  const windowFor = async (operationIds: string[]) =>
    (await journal.reads.operationWindow({ operationIds })).snapshot

  post('opener')
  await send('opener', 'turn-a')
  await turn('turn-a', 'opener', 'running')
  for (const wake of ['wake-1', 'wake-2']) {
    post(wake, true)
    await send(wake, 'turn-a', 'turn-a')
  }
  saveGroupPeerAnswer(groups, 'wake-1', 'Use build 42.')
  const running = await windowFor(['wake-2', 'wake-1', 'opener'])
  const live = indexBotGroupJournal(running)
  expect(live('opener').items.map(({ itemId }) => itemId)).toContain(firstTurn)
  expect(live('wake-1')).toEqual({ items: [], joined: { ended: false } })
  expect(live('wake-2')).toEqual({ items: [], joined: { ended: false } })
  const sharedAlias = {
    items: running.items.map((item) =>
      item.body.kind === 'turn'
        ? { ...item, body: { ...item.body, userItemId: 'shared-provider-item' } }
        : item
    ),
    submissions: running.submissions
      .map((submission) => ({ ...submission, providerItemId: 'shared-provider-item' }))
      .toReversed()
  }
  expect(botGroupTurnOperation(sharedAlias, firstTurn)).toBe('opener')
  const partial = {
    items: [],
    submissions: running.submissions.filter(({ clientMessageId }) => clientMessageId === 'wake-2')
  }
  expect(indexBotGroupJournal(partial)('wake-2')).toEqual({ items: [], joined: { ended: false } })
  expect(botGroupTurnOperation(partial, firstTurn)).toBeNull()
  const older = indexBotGroupJournal({
    items: running.items,
    submissions: partial.submissions.map(
      ({ answeredInTurn: _delivery, ...submission }) => submission
    )
  })('wake-2')
  expect(older.items.some(({ itemId }) => itemId === firstTurn)).toBe(true)
  expect(await replies()).toEqual(new Map([['wake-1', 'Use build 42.']]))
  expect(mailTurnRan(saved('wake-1'))).toBe(false)

  await finish('turn-a', 'opener', '@Atlas Release notes checked.')
  await handoffRead.promise
  expect(await replies()).toEqual(
    new Map([
      ['opener', '@Atlas Release notes checked.'],
      ['wake-1', 'Use build 42.']
    ])
  )
  expect(saved('opener')).toMatchObject({
    reply: '@Atlas Release notes checked.',
    handedOff: ['atlas']
  })
  expect(groups.store.message('handoff:opener:atlas')?.turns[0]?.botId).toBe('atlas')
  expect(saved('wake-1')).toMatchObject({ reply: null })
  expect(saved('wake-2')).toMatchObject({ reply: null })
  expect(saved('wake-1')?.handedOff).toBeUndefined()
  expect(saved('wake-2')?.handedOff).toBeUndefined()

  await journal.close()
  journal = await openJournal()
  expect(indexBotGroupJournal(await windowFor(['wake-1']))('wake-1')).toEqual({
    items: [],
    joined: { ended: true }
  })

  post('fresh-wake', true)
  await send('fresh-wake', 'turn-b', 'turn-a')
  await turn('turn-b', 'fresh-wake', 'running')
  const fresh = indexBotGroupJournal(await windowFor(['fresh-wake']))('fresh-wake')
  expect(fresh.joined).toBeUndefined()
  expect(fresh.items.map(({ itemId }) => itemId)).toContain(secondTurn)
  await finish('turn-b', 'fresh-wake', 'Follow-up checked.')
  expect(await replies()).toEqual(
    new Map([
      ['opener', '@Atlas Release notes checked.'],
      ['wake-1', 'Use build 42.'],
      ['fresh-wake', 'Follow-up checked.']
    ])
  )
  expect(saved('fresh-wake')).toMatchObject({ reply: 'Follow-up checked.', handedOff: [] })

  await removeBotFromGroups(groups, member.botId)
  const frozen = groups.store.message('wake-1')!
  expect(frozen.turns[0]).toMatchObject({
    revoked: true,
    frozenItems: [],
    joinedTurn: true,
    answer: 'Use build 42.'
  })
  expect(saved('wake-2')).toMatchObject({ revoked: true, frozenItems: [], joinedTurn: true })
  expect(saved('fresh-wake')?.frozenItems?.some(({ itemId }) => itemId === secondTurn)).toBe(true)

  // A rollback writer knows the frozen rows and durable answer, and strips the unknown join flag.
  const { joinedTurn: _joined, ...legacyWake } = frozen.turns[0]!
  const retiredAtlas = { ...atlas, revoked: true as const, frozenItems: [] }
  groups.store.update({ ...frozen, turns: [retiredAtlas, legacyWake] })
  const rewritten = new BotGroupStore(db.db).message(frozen.id)!
  expect(rewritten.turns).toEqual([retiredAtlas, frozen.turns[0]])
  expect(withBotGroupTurnAnswer([], rewritten.turns[1]!)).toMatchObject([
    { role: 'assistant', blocks: [{ type: 'text', text: 'Use build 42.' }] }
  ])
})
