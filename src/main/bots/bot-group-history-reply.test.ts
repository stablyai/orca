import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withBotGroupTurnAnswer } from '../../shared/bots/bot-group-schema'
import type { BotGroupMessage } from '../../shared/bots/bot-group'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { presentPageAnswers } from './bot-group-remote-answers'
import { runtimeBotGroups } from './bot-group-runtime'

const TURN = {
  botId: 'bot-a',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: 'bot-group-member-scout'
} as const

let directory: string
let db: OrchestrationDb
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-group-history-reply-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it('restores a settled Antigravity reply when the room journal no longer has its operation', async () => {
  const runtime = {
    getOrchestrationDb: () => db,
    bots: { assertEnabled: () => {} },
    notifyBotGroupsChanged: () => {}
  } as unknown as OrcaRuntimeService
  const groups = runtimeBotGroups(runtime)
  groups.store.put({
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [{ botId: TURN.botId, sessionId: TURN.sessionId }],
    replyMode: { kind: 'all' }
  })
  const saved = 'The finished reply stays visible.'
  const olderReply = 'old'.repeat(20_000)
  for (let index = 0; index < 10; index++) {
    groups.store.append({
      id: `old-${index}`,
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Earlier post',
      createdAt: index + 1,
      turns: [{ ...TURN, agent: 'antigravity', operationId: `old-op-${index}`, reply: olderReply }]
    })
  }
  groups.store.append({
    id: 'antigravity-post',
    groupId: 'room-1',
    author: { kind: 'owner' },
    text: 'Current post',
    createdAt: 20,
    turns: [
      { ...TURN, agent: 'antigravity', operationId: 'finished', reply: saved },
      { ...TURN, agent: 'antigravity', operationId: 'working' },
      { ...TURN, operationId: 'other-agent', reply: 'Never part of this fallback.' },
      {
        ...TURN,
        agent: 'antigravity',
        operationId: 'long-reply',
        reply: `${'a'.repeat(15_999)}😀tail`
      }
    ]
  })

  const page = groups.read({ groupId: 'room-1' })
  const [finished, working, other, long] = page.messages.find(
    ({ id }) => id === 'antigravity-post'
  )!.turns
  const fallback = withBotGroupTurnAnswer([], finished!)
  expect(fallback).toMatchObject([{ role: 'assistant', blocks: [{ type: 'text', text: saved }] }])
  expect(withBotGroupTurnAnswer(fallback, finished!)).toEqual(fallback)
  expect(working!.reply).toBeUndefined()
  expect(other!.reply).toBeUndefined()
  expect(long!.reply).toBe('a'.repeat(15_999))
  const old = page.messages.filter(({ id }) => id.startsWith('old-'))
  expect(old[0]!.turns[0]!.reply).toBe('')
  expect(old.at(-1)!.turns[0]!.reply).toBe(olderReply.slice(0, 16_000))
  expect(groups.store.message('old-0')!.turns[0]!.reply).toBe(olderReply)
})

it('keeps a quiet reply silent when the page has only three characters left', () => {
  const turn = { ...TURN, agent: 'antigravity' } as const
  const quiet = { ...turn, operationId: 'quiet', reply: 'NO_REPLY' }
  const post = (
    id: string,
    createdAt: number,
    turns: BotGroupMessage['turns']
  ): BotGroupMessage => ({
    id,
    groupId: 'room-1',
    author: { kind: 'owner' },
    text: 'Post',
    createdAt,
    sequence: createdAt,
    turns
  })
  const page = presentPageAnswers([
    post('older', 1, [quiet, { ...turn, operationId: 'mixed', reply: 'NO_REPLY\n\nOkay.' }]),
    post(
      'newer',
      2,
      Array.from({ length: 8 }, (_, index) => ({
        ...turn,
        operationId: `new-${index}`,
        reply: 'x'.repeat(index === 0 ? 15_997 : 16_000)
      }))
    )
  ])

  const [silent, mixed] = page[0]!.turns
  expect(withBotGroupTurnAnswer([], silent!)).toEqual([])
  expect(silent!.reply).toBe('')
  expect(mixed!.reply).toBe('Oka')
  expect(quiet.reply).toBe('NO_REPLY')
})
