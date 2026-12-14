import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runtimeBotGroups } from './bot-group-runtime'
import type { BotSessionStart } from './bot-session-start'
import { withBotGroupTurnAnswer } from '../../shared/bots/bot-group'

const provider = vi.hoisted(() => ({
  start: vi.fn(),
  next: vi.fn(),
  groupJournal: vi.fn()
}))
vi.mock('./bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: provider.start,
  requireStructuredHost: async () => ({
    deps: { store: { getConversation: () => undefined } },
    journalReads: provider.groupJournal
  })
}))
vi.mock('./bot-run-turn-watch', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  watchBotTurnEnds: () => ({ next: provider.next, dispose() {} })
}))

it('returns only the marked answer from the selected private chat and does not dispatch a replay', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-private-room-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const secret = randomUUID()
  const filename = join(directory, 'input.txt')
  writeFileSync(filename, secret)
  const bots = ['Leader', 'Peer'].map((name) => ({
    id: name,
    name,
    agent: 'claude',
    avatar: null,
    hostId: 'local'
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the room reads only these runtime ports.
  const groups = runtimeBotGroups({
    getOrchestrationDb: () => db,
    bots: { list: () => bots, assertEnabled() {}, enabled: () => true },
    notifyBotGroupsChanged() {}
  } as unknown as OrcaRuntimeService)
  groups.store.put({
    id: 'test',
    name: 'Test',
    createdAt: 1,
    hostId: 'local',
    revision: 1,
    folder: directory,
    folderWorkspaceId: 'test',
    members: bots.map((bot) => ({ botId: bot.id, sessionId: `bot-group-member-${bot.name}` })),
    replyMode: { kind: 'bot', botId: 'Leader', privateWork: true }
  })
  let result = ''
  provider.start.mockImplementation(async (_runtime, bot, input: BotSessionStart) => {
    expect(bot.id).toBe('Leader')
    expect(input.background).toBe(true)
    expect(input.sessionId).not.toContain('bot-group-member-')
    expect(input.message?.text).toContain(filename)
    result = `internal progress\n[Room reply ${input.message!.clientMessageId}]\n${readFileSync(
      filename,
      'utf8'
    )}`
    return input.sessionId
  })
  provider.next.mockImplementation(async () => ({ outcome: 'success', message: result }))
  const request = {
    groupId: 'test',
    revision: 1,
    messageId: randomUUID(),
    text: `Read ${filename}`
  }
  const { turns } = await groups.send(request)
  await vi.waitFor(() =>
    expect(groups.store.message(request.messageId)?.turns[0]?.reply).toBe(secret)
  )
  await groups.send(request)
  expect(provider.start).toHaveBeenCalledTimes(1)
  expect(turns).toHaveLength(1)
  const page = groups.read({ groupId: 'test' })
  const reply = page.messages[0]!.turns[0]!
  expect(withBotGroupTurnAnswer([], reply)[0]?.blocks).toEqual([{ type: 'text', text: secret }])
  expect(await groups.turnRows({ groupId: 'test', operationId: reply.operationId })).toEqual([])
  expect(JSON.stringify(page)).not.toContain('internal progress')
  expect(provider.groupJournal).not.toHaveBeenCalled()
  provider.next.mockResolvedValueOnce({ outcome: 'success', message: 'private progress only' })
  const failed = await groups.send({ ...request, messageId: randomUUID() })
  await vi.waitFor(() =>
    expect(groups.store.message(failed.id)?.turns[0]?.error).toBe(
      'Background work could not return a result.'
    )
  )
  const rejected = groups.store.message(failed.id)!.turns[0]!
  expect(rejected.reply).toBeUndefined()
  expect(JSON.stringify(groups.read({ groupId: 'test' }))).not.toContain('private progress only')
  expect(await groups.turnRows({ groupId: 'test', operationId: rejected.operationId })).toEqual([])
})
