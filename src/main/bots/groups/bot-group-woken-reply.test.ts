import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import { botGroupTurnChain } from '#shared/bots/groups/bot-group-turn-chain.test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { clearHostQuitPending, markHostQuitPending } from '../../host/host-shutdown-state'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { removeBotFromGroups } from './bot-group-membership'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import { presentBotGroupPageMessage, readBotGroupTurnRows } from './bot-group-turn-rows'
import {
  assistantText,
  successResult,
  taskNotif
} from '../runs/bot-run-background-work.test-fixture'
import { closeRunHarnesses, createRunHarness } from '../runs/bot-run-harness.test-fixture'
import { journalSubmission } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({
      operationWindow: journal,
      acceptedSendOfRow: async (itemId: string) => {
        const { snapshot }: ReturnType<typeof chat> = await journal()
        return snapshot.submissions.find(
          ({ clientMessageId }) => agentJournalSubmissionKey(clientMessageId) === itemId
        )
      }
    })
  })
}))
vi.mock('../chats/bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async () => {}
}))

const SCOUT = 'bot-group-member-scout'
const LINE = `woken:${SCOUT}:turn-1`
const BOTS = [
  { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
  { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' }
] as const
const said = (text: string, role: 'assistant' | 'user' = 'assistant'): AgentJournalItemBody => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})

/** The member's chat: the room post `original` opened turn 0, then turn 1 (`opener`: its record's). */
function chat(
  steps: readonly AgentJournalItemBody[],
  { opener = 'turn-1', failed = false }: { opener?: string; failed?: boolean } = {}
) {
  const chain = botGroupTurnChain(['original', null])
  const items: AgentJournalRenderItem[] = chain.items.map((item) =>
    item.itemId === 'turn-1' && item.body.kind === 'turn'
      ? {
          ...item,
          body: { ...item.body, userItemId: opener, outcome: failed ? 'failure' : 'success' }
        }
      : item
  )
  steps.forEach((body, index) =>
    items.push({
      itemId: `step-${index}`,
      sequence: items.length + 1,
      revision: 1,
      observedAt: 30,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body
    })
  )
  return { snapshot: { items, submissions: chain.submissions } }
}

function room() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-woken-reply-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime: OrcaRuntimeService = Object.assign(Object.create(null), {
    parts: {
      bots: {
        notifyBotGroupsChanged: () => {},
        records: {
          departures: NO_MOVING_BOTS,
          assertEnabled: () => {},
          enabled: () => true,
          list: () => BOTS
        }
      },
      orchestration: {
        getOrchestrationDb: () => db,
        getExistingOrchestrationDbForReceipts: () => db
      },
      window: { windowOwnership: { isFrozenForQuit: () => false } }
    }
  })
  const groups = runtimeBotGroups(runtime)
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SCOUT },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' }
    ],
    replyMode: { kind: 'all' }
  }
  groups.store.put(group)
  const post = (id: string) =>
    groups.store.append({
      id,
      groupId: group.id,
      author: { kind: 'owner' },
      text: id,
      createdAt: 1,
      turns: [
        {
          operationId: id,
          botId: 'bot-0',
          botName: 'Scout',
          avatar: null,
          agent: 'claude',
          sessionId: SCOUT
        }
      ]
    })
  post('original')
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(runtime)
  }
  return { groups, group, post, restart }
}

const wake = (groups: BotGroupRuntime, read: ReturnType<typeof chat>, turnId = '1') => {
  journal.mockReset()
  journal.mockResolvedValue(read)
  return noteBotGroupMemberReply(groups.runtime, SCOUT, turnId)
}

/** What the room shows, in order: each line's id, with the replies that stand on it. */
function shown({ store }: BotGroupRuntime) {
  const range = {
    first: 0,
    last: 1_000,
    throughId: store.roomReplies.latestBotGroupReplyId('room-1', undefined)
  }
  const replies = [...store.roomReplies.listBotGroupRoomReplyWakes('room-1', undefined, range)]
  return botGroupRoomTimeline(
    store.messages('room-1').map(presentBotGroupPageMessage),
    replies.flatMap(({ reply }) => reply ?? [])
  ).map(({ id, turns }) => [id, ...turns.flatMap((turn) => turn.reply ?? [])])
}

it('posts a woken turn’s reply as the room’s newest and hands off once, across a restart', async () => {
  const { groups, post, restart } = room()
  post('later')
  journal.mockReset()
  journal.mockResolvedValue(chat([said('@Bob the build is ready')]))
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SCOUT, '1')
  const restored = restart()
  clearHostQuitPending()
  await resumeBotGroupReplies(restored, () => true)
  await noteBotGroupMemberReply(restored.runtime, SCOUT, '1')
  expect(shown(restored)).toEqual([
    ['original'],
    ['later'],
    [LINE, '@Bob the build is ready'],
    [`handoff:${LINE}:bot-1`]
  ])
  expect(restored.store.listing()[0].latest?.text).toBe('@Bob the build is ready')
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('tells a Codex goal turn, whose named prompt exists nowhere, from a prompt typed outside Orca', async () => {
  const opener = 'codex:thread:1:0'
  const { groups } = room()
  const typed = chat([said('Private answer')], { opener })
  typed.snapshot.items.splice(2, 0, {
    itemId: opener,
    sequence: 2.5,
    revision: 1,
    observedAt: 20,
    body: said('Private question', 'user')
  })
  await wake(groups, typed)
  expect(shown(groups)).toEqual([['original']])
  await wake(groups, chat([said('Goal step done')], { opener }))
  expect(shown(groups)).toEqual([['original'], [LINE, 'Goal step done']])
})

it.each([
  ['a quiet reply', () => chat([said('NO_REPLY')])],
  ['no reply text', () => chat([])],
  ['a failed turn', () => chat([said('Partial')], { failed: true })],
  [
    'a prompt typed outside Orca',
    () => {
      const read = chat([said('Private answer')], { opener: 'claude:native:prompt' })
      read.snapshot.items.splice(2, 0, {
        itemId: 'claude:native:prompt',
        sequence: 2.5,
        revision: 1,
        observedAt: 20,
        body: said('Private question', 'user')
      })
      return read
    }
  ]
])('posts nothing for %s', async (_, read) => {
  const { groups } = room()
  await wake(groups, read())
  expect(shown(groups)).toEqual([['original']])
})

it('posts nothing once a person stopped the request or the member left', async () => {
  const { groups, group } = room()
  const [scout, bob] = group.members
  groups.store.put({ ...group, members: [{ ...scout, stoppedThroughSequence: 1 }, bob] })
  await wake(groups, chat([said('Done')]))
  expect(shown(groups)).toEqual([['original']])

  groups.store.put(group)
  journal.mockReset()
  journal.mockImplementation(async () => {
    groups.store.put({ ...group, members: [bob] })
    return chat([said('Done')])
  })
  await noteBotGroupMemberReply(groups.runtime, SCOUT, '1')
  expect(shown(groups)).toEqual([['original']])
})

it('posts the whole reply once when a person’s post joined the woken turn', async () => {
  const { groups, post } = room()
  post('joined')
  const read = chat([said('Build done.'), said('joined', 'user'), said('Yes, it is green.')])
  read.snapshot.submissions.push(
    journalSubmission({
      clientMessageId: 'joined',
      providerItemId: 'step-1',
      answeredInTurn: { via: 'steer', turnItemId: 'turn-1' }
    })
  )
  await wake(groups, read)
  const rows = shown(groups)
  expect(rows.slice(0, 2)).toEqual([['original'], ['joined']])
  expect(rows).toHaveLength(3)
  expect(rows[2][1]).toContain('Yes, it is green.')
})

it('keeps the woken turn’s rows when its bot leaves the room', async () => {
  const { groups } = room()
  await wake(groups, chat([said('Build done.')]))
  const rows = await readBotGroupTurnRows(groups, 'room-1', LINE)
  expect(rows.map(({ itemId }) => itemId)).toEqual(['turn-1', 'step-0'])
  await removeBotFromGroups(groups, 'bot-0')
  expect(await readBotGroupTurnRows(groups, 'room-1', LINE)).toEqual(rows)
})

/** `openers`' chat, whose last turn the member opened itself and ended with `reply`. */
function wokenChat(openers: readonly (string | null)[], reply: string, originTurnItemId?: string) {
  const { items, submissions } = botGroupTurnChain([...openers, null])
  const last = items.at(-1)
  if (last?.body.kind !== 'turn') {
    throw new Error('the chain ends in a turn')
  }
  last.body = { ...last.body, outcome: 'success', originTurnItemId }
  items.push({
    itemId: 'reply',
    sequence: items.length + 1,
    revision: 1,
    observedAt: 30,
    turnScope: { kind: 'turn', turnItemId: last.itemId },
    body: said(reply)
  })
  return { snapshot: { items, submissions } }
}

it('serves the request that started the work, not a later post, and its Stop holds', async () => {
  const read = wokenChat(['original', 'B'], '@Bob announce it', 'turn-0')
  const { groups, group, post } = room()
  post('B')
  const [scout, bob] = group.members
  groups.store.put({ ...group, members: [{ ...scout, stoppedThroughSequence: 1 }, bob] })
  await wake(groups, read, '2')
  expect(shown(groups)).toEqual([['original'], ['B']])

  groups.store.put(group)
  await wake(groups, read, '2')
  const line = `woken:${SCOUT}:turn-2`
  expect(groups.store.message(line)?.rootRequestId).toBe('original')
  expect(groups.store.message(`handoff:${line}:bot-1`)?.rootRequestId).toBe('original')
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
})

it('posts nothing when the turn that started the work is gone', async () => {
  const { groups } = room()
  await wake(groups, wokenChat(['original'], 'Done', 'turn-cleared'), '1')
  expect(shown(groups)).toEqual([['original']])
})

it('posts nothing for work that a prompt typed outside Orca started', async () => {
  const { groups } = room()
  const read = wokenChat(['original', null], 'Private X finished')
  const typed = read.snapshot.items.find(({ itemId }) => itemId === 'turn-1')
  if (typed?.body.kind === 'turn') {
    typed.body = { ...typed.body, userItemId: 'claude:native:prompt' }
  }
  await wake(groups, read, '2')
  expect(shown(groups)).toEqual([['original']])
})

it('reads further back than its first window for the request', async () => {
  const { groups } = room()
  const { snapshot } = wokenChat(['original', null, null], 'Done')
  journal.mockReset()
  journal.mockImplementation(async ({ turnIds }: { turnIds?: string[] }) => ({
    snapshot: {
      ...snapshot,
      items: snapshot.items.slice(turnIds ? 2 : 0)
    }
  }))
  await noteBotGroupMemberReply(groups.runtime, SCOUT, '3')
  expect(groups.store.message(`woken:${SCOUT}:turn-3`)?.rootRequestId).toBe('original')
})

it.each([
  ['mail', 'turn-0'],
  ['answer', 'turn-0'],
  // Its record can lose that name once it answered a second job too.
  ['mail', undefined]
] as const)(
  'wakes a member once when the woken turn’s own %s already did, across a restart (%s)',
  async (kind, originAtEnd) => {
    const { groups, post, restart } = room()
    post('B')
    const read = wokenChat(['original', 'B'], 'I asked @Bob to review', 'turn-0')
    journal.mockReset()
    journal.mockResolvedValue(read)
    const scope = await groups.peerScope(SCOUT, 'bot-1', {
      rootItemId: agentJournalSubmissionKey('B'),
      turnItemId: 'turn-2'
    })
    if (kind === 'mail') {
      groups.noteMailed(scope, 'bot-1', 'msg-1')
    } else {
      groups.saveAnswer({ ...scope!, askerBotId: 'bot-1' }, 'Yes')
    }
    const line = `woken:${SCOUT}:turn-2`
    const restored = restart()
    await wake(restored, wokenChat(['original', 'B'], 'I asked @Bob to review', originAtEnd), '2')
    expect(shown(restored)).toEqual([['original'], ['B'], [line, 'I asked @Bob to review']])
  }
)

it.each(['original', 'handed on'])(
  'sends the request its work came from when other work ran since (%s)',
  async (from) => {
    const { groups, post } = room()
    const { turns, ...line } = post('B')
    const served = { rootRequestId: 'B', rootSequence: line.sequence }
    const handed = turns.map((turn) => ({ ...turn, operationId: 'handed on' }))
    const author = { kind: 'bot', id: 'bot-1', name: 'Bob' } as const
    groups.store.append({ ...line, ...served, id: 'handed on', author, turns: handed })
    const openers = from === 'original' ? ['original', 'handed on'] : ['handed on', 'original']
    journal.mockReset()
    journal.mockResolvedValue(wokenChat(openers, 'Done', 'turn-0'))
    const scope = await groups.peerScope(SCOUT, 'bot-1', {
      rootItemId: agentJournalSubmissionKey(openers[1]!),
      turnItemId: 'turn-2'
    })
    const request = from === 'original' ? 'original' : 'B'
    expect(scope).toMatchObject({
      operationId: from,
      rootRequestId: request,
      originalHumanInstruction: expect.stringContaining(request)
    })
  }
)

it('hands off to a member that only an earlier turn mailed', async () => {
  const { groups } = room()
  const read = wokenChat(['original'], '@Bob please review')
  journal.mockReset()
  journal.mockResolvedValue(read)
  const scope = await groups.peerScope(SCOUT, 'bot-1', {
    rootItemId: agentJournalSubmissionKey('original'),
    turnItemId: 'turn-0'
  })
  groups.noteMailed(scope, 'bot-1', 'msg-1')
  await wake(groups, read, '1')
  expect(shown(groups).map(([id]) => id)).toContain(`handoff:${LINE}:bot-1`)
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
})

it('puts the answer on its post when other work ends as the member reads it after a restart', async () => {
  onTestFinished(closeRunHarnesses)
  const { groups } = room()
  const member = createRunHarness()
  member.openUserTurn('earlier', 'Scan the repo')
  member.launchCommand('scan')
  member.frame(assistantText('started', 'Started the scan.'))
  member.frame(successResult('r-earlier'))
  member.queuePrompt('original', 'Is the build ready?')
  member.handOverPrompt('original')
  await member.restartOrca(['bash_scan'])
  member.frame({
    type: 'user',
    uuid: member.promptUuid('original'),
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text: 'Is the build ready?' }] }
  })
  member.frame(taskNotif('notice-scan', 'bash_scan', 'toolu_scan'))
  member.frame(assistantText('answer', 'The build is ready.'))
  member.frame(successResult('r-original'))
  const { operationWindow } = await member.host.journalReads()
  journal.mockReset()
  journal.mockImplementation(operationWindow)
  const { items } = (await operationWindow({ operationIds: [], latestTurns: 1 })).snapshot
  const turn = items.findLast(({ body }) => body.kind === 'turn')?.body
  await noteBotGroupMemberReply(groups.runtime, SCOUT, turn?.kind === 'turn' ? turn.turnId : '')
  expect(shown(groups)).toEqual([['original', 'The build is ready.']])
})
