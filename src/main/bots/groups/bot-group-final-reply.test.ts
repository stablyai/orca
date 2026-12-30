import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { GroupJournal } from '#shared/bots/groups/bot-group-turn-takeovers'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { clearHostQuitPending, markHostQuitPending } from '../../host/host-shutdown-state'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { handOffGroupMentions, noteGroupTurnMailed } from './bot-group-mention-handoffs'
import { saveGroupPeerAnswer } from './bot-group-peer-answer'
import { runtimeBotGroups } from './bot-group-runtime'
import { groupTurnSnapshot as snapshot } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() =>
  vi.fn(async (): Promise<{ snapshot: GroupJournal }> => ({
    snapshot: { items: [], submissions: [] }
  }))
)
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent })
  })
}))

const SESSION = 'bot-group-member-scout'
const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

function room() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-final-reply-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime = {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: {
          assertEnabled: () => {},
          enabled: () => true,
          list: () => [
            { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
            { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' },
            { id: 'bot-2', name: 'Eve', avatar: null, agent: 'claude' }
          ]
        }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement and history only use these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  const groupId = 'room-1'
  store.put({
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' },
      { botId: 'bot-2', sessionId: 'bot-group-member-eve' }
    ],
    replyMode: { kind: 'all' }
  })
  const append = (id: string) =>
    store.append({
      id,
      groupId,
      author: { kind: 'owner' },
      text: 'Check the item',
      createdAt: 0,
      turns: [{ ...TURN, operationId: id }]
    })
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(groups.runtime)
  }
  return { groups, store, groupId, append, restart }
}

it('replays an ordinary reply below what came since and hands it off once on veto', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say('@Bob finish')) })
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'original', after: 1 }])
  expect(store.message('original')?.turns[0].reply).toBeUndefined()
  const later = store.append({
    id: 'later',
    groupId,
    author: { kind: 'owner' },
    text: 'Newer post',
    createdAt: 30,
    turns: []
  })
  store.setLatest(groupId, { authorName: null, text: later.text, at: 30 }, { post: later.sequence })
  clearHostQuitPending()
  await vi.waitFor(() => {
    expect(store.message('reply:original')?.turns[0].handedOff).toEqual(['bot-1'])
    expect(groups.deliveries.size).toBe(0)
  })
  expect(store.messages(groupId).filter((line) => line.mentioned)).toHaveLength(1)
  expect(store.listing()[0].latest?.text).toBe('@Bob finish')
})

it('hands off to a name in the link text but not to names in link targets', async () => {
  const { groups, store, groupId, append } = room()
  await resumeBotGroupReplies(groups, () => true)
  append('original')
  const reply = '[@Eve][@Bob] check [this build](@Bob).\n\n[@Bob]: https://example.org/release'
  journal.mockResolvedValueOnce({ snapshot: snapshot('original', 'success', say(reply)) })
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  expect(store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-2'
  ])
})

it('keeps the unread question alongside a mention in an oversized reply', async () => {
  const { groups, groupId, store, append } = room()
  store.put({ ...store.get(groupId), briefHistory: true })
  const post = append('original')
  const text = `[build](@Bob) ${'progress '.repeat(1_200)} @Bob check the release`
  const speaker = { ...post.turns[0], reply: text, answer: 'Build 42 passed' }
  store.update({ ...post, turns: [speaker] })

  // Pause admission so we can read the actual pending context a retry would send.
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await handOffGroupMentions(groups, post, speaker, { full: text, text }, () => true)
  const context = store.pendingContext(store.pending()[0].turn.operationId)
  expect(context?.length).toBeLessThanOrEqual(4_000)
  expect(JSON.parse(context ?? '[]')).toMatchObject([
    { author: { kind: 'owner' }, text: 'Check the item' },
    {
      author: { name: 'Scout' },
      text: expect.stringContaining('@Bob check the release\n\nBuild 42 passed')
    }
  ])
  expect(store.message(post.id)?.turns[0].reply).toBe(text)
  clearHostQuitPending()
  await vi.waitFor(() => expect(store.pending()).toEqual([]))
})

it('honors mail and corrections that arrive while a handoff reads a newer report', async () => {
  const { groups, groupId, store, append } = room()
  store.put({ ...store.get(groupId), briefHistory: true })
  const post = append('original')
  const text = `${'progress '.repeat(840)} @Eve @Bob verify the build`
  const speaker = { ...post.turns[0], reply: text, answer: 'Build 42 passed' }
  const reporter = {
    ...TURN,
    botId: 'bot-2',
    botName: 'Eve',
    sessionId: 'bot-group-member-eve',
    operationId: 'report'
  }
  store.update({ ...post, turns: [speaker] })
  store.append({
    id: 'newer',
    groupId,
    author: { kind: 'owner' },
    text: 'log '.repeat(800),
    createdAt: 1,
    turns: [reporter]
  })
  journal.mockImplementationOnce(async () => {
    noteGroupTurnMailed(groups, { operationId: 'original' }, 'bot-2')
    saveGroupPeerAnswer(groups, { operationId: 'original', askerBotId: null }, 'Approval revoked')
    return { snapshot: snapshot('report', 'success', say(`${'log '.repeat(1500)}Failed on retry`)) }
  })
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await handOffGroupMentions(groups, post, speaker, { full: text, text }, () => true)
  expect(store.message(post.id)?.turns[0].handedOff).toEqual(['bot-1'])
  const context = store.pendingContext(store.pending()[0].turn.operationId)
  expect(context?.length).toBeLessThanOrEqual(4_000)
  expect(JSON.parse(context ?? '[]')).toMatchObject([
    { omitted: 'Earlier room messages' },
    {
      author: { name: 'Scout' },
      text: expect.stringContaining('@Bob verify the build\n\nBuild 42 passed\n\nApproval revoked')
    },
    { author: { name: 'Eve' }, truncated: 'start', text: expect.stringMatching(/Failed on retry$/) }
  ])
  clearHostQuitPending()
  await vi.waitFor(() => expect(store.pending()).toEqual([]))
})

it('recovers a completed owner turn and both peer handoffs once after restart', async () => {
  const { groups, groupId, append, restart } = room()
  append('original')
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, 'original')
  const restored = restart()
  clearHostQuitPending()
  onTestFinished(() => {
    journal.mockReset()
  })
  journal.mockResolvedValue({
    snapshot: snapshot('original', 'success', say('@Bob @Eve finish'))
  })
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  expect(restored.store.listing()[0].latest?.text).toBe('@Bob @Eve finish')
  expect(restored.store.messages(groupId).map((line) => line.id)).toEqual([
    'original',
    'handoff:original:bot-1',
    'handoff:original:bot-2'
  ])
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('keeps a recovered mention replayable if ownership ends while the room queue is held', async () => {
  const { groups, store, groupId, append } = room()
  const root = append('original')
  store.update({ ...root, turns: [{ ...root.turns[0], reply: 'Started' }] })
  store.append({
    id: 'mail:report',
    groupId,
    rootRequestId: root.id,
    rootSequence: root.sequence,
    author: { kind: 'bot', id: TURN.botId, name: TURN.botName },
    text: 'Worker done',
    createdAt: 5,
    mailFollowUp: true,
    turns: [{ ...TURN, operationId: 'report', mailbox: true, placed: true }]
  })
  const end = { snapshot: snapshot('report', 'success', say('@Bob finish')) }
  journal.mockResolvedValue(end)
  onTestFinished(() => {
    journal.mockReset()
  })
  const lock = Promise.withResolvers<void>()
  groups.queues.set(groupId, lock.promise)
  let current = true
  const recovery = resumeBotGroupReplies(groups, () => current)
  await vi.waitFor(() => expect(groups.queues.get(groupId)).not.toBe(lock.promise))
  current = false
  lock.resolve()
  await recovery
  expect(store.message('mail:report')?.turns[0].handedOff).toBeUndefined()
  expect(store.pendingReplyIntents(0)).toMatchObject([{ turnId: 'report' }])
  await resumeBotGroupReplies(groups, () => true)
  expect(store.message('mail:report')?.turns[0].handedOff).toEqual(['bot-1'])
  expect(store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
})
