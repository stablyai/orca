import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCodexHistoryFixture } from '../../native-chat/agent-session-journal/history-import/codex-history-test-fixture'
import {
  botMoveCodexRolloutPath,
  codexRolloutDestination,
  readCodexChatRollouts
} from './bot-move-codex-chats'
import {
  publishBotMoveChat,
  unpublishBotMoveChat,
  type BotMoveWrittenChat
} from './bot-move-chat-publish'

const PARENT = '11111111-1111-4111-8111-111111111111'
const FORK = '22222222-2222-4222-8222-222222222222'
const DAY = '2026/10/27'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-codex-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

/** A Codex home holding a chat and the fork the bot's chat is, reading the first two turns from it. */
async function codexHomeWithFork(home: string) {
  const day = join(home, 'sessions', ...DAY.split('/'))
  await mkdir(day, { recursive: true })
  const parent = await writeCodexHistoryFixture(day, PARENT, ['one', 'two'])
  const parentBytes = await readFile(parent.filePath)
  const fork = await writeCodexHistoryFixture(day, FORK, ['three'], {
    thread_id: PARENT,
    end_ordinal_exclusive: 9,
    end_byte_offset: parentBytes.length
  })
  return { parent: parent.filePath, fork: fork.filePath }
}

describe('moving a Codex chat', () => {
  it('carries the chat’s rollout and the parent it reads from, and places both unchanged', async () => {
    const oldHome = join(folder, 'old-codex')
    const newHome = join(folder, 'new-codex')
    const { parent, fork } = await codexHomeWithFork(oldHome)

    const rollouts = await readCodexChatRollouts(fork)
    expect(rollouts.map((rollout) => rollout.homePath)).toEqual([
      `sessions/${DAY}/rollout-2026-10-27T00-00-00-${FORK}.jsonl`,
      `sessions/${DAY}/rollout-2026-10-27T00-00-00-${PARENT}.jsonl`
    ])
    expect(botMoveCodexRolloutPath({ sessionId: 'chat-1' }, rollouts[0]!.homePath)).toBe(
      `chat/chat-1/codex/sessions/${DAY}/rollout-2026-10-27T00-00-00-${FORK}.jsonl`
    )

    const written: BotMoveWrittenChat[] = []
    for (const rollout of rollouts) {
      const destination = codexRolloutDestination(newHome, rollout.homePath)
      const entry: BotMoveWrittenChat = {
        agent: 'codex',
        temp: `${destination}.orca-move-m1`,
        destination
      }
      written.push(entry)
      await publishBotMoveChat({
        source: rollout.sourcePath,
        written: entry,
        // Codex records its folder in the rollout, but resumes in the folder Orca gives it.
        oldHome: '/Users/a/.orca/bots/reviewer',
        newHome: '/home/b/.orca/bots/reviewer',
        owned: async () => undefined
      })
    }
    // Byte for byte: the fork reads its parent up to a byte offset.
    for (const [index, source] of [fork, parent].entries()) {
      const moved = await readFile(written[index]!.destination)
      expect(moved.equals(await readFile(source))).toBe(true)
    }
    // And the new home's lineage reads the same way.
    const moved = await readCodexChatRollouts(written[0]!.destination)
    expect(moved.map((rollout) => rollout.homePath)).toEqual(
      rollouts.map((rollout) => rollout.homePath)
    )

    for (const entry of written) {
      await unpublishBotMoveChat(entry)
      await expect(stat(entry.destination)).rejects.toThrow()
    }
  })

  it('keeps a parent already here with the same bytes, and never takes it back', async () => {
    const { parent } = await codexHomeWithFork(join(folder, 'old-codex'))
    const destination = join(folder, 'new-codex', 'sessions', 'parent.jsonl')
    await mkdir(join(folder, 'new-codex', 'sessions'), { recursive: true })
    await writeFile(destination, await readFile(parent))
    const entry: BotMoveWrittenChat = { agent: 'codex', temp: `${destination}.tmp`, destination }
    const homes = { oldHome: '/a', newHome: '/b' }
    await publishBotMoveChat({ source: parent, written: entry, ...homes, owned: async () => {} })
    expect(entry.placed).toEqual({})
    await unpublishBotMoveChat(entry)
    expect((await readFile(destination)).equals(await readFile(parent))).toBe(true)
  })

  it('refuses a different conversation in the place a rollout goes', async () => {
    const { parent } = await codexHomeWithFork(join(folder, 'old-codex'))
    const destination = join(folder, 'new-codex', 'parent.jsonl')
    await mkdir(join(folder, 'new-codex'), { recursive: true })
    await writeFile(destination, 'someone else’s\n')
    const entry: BotMoveWrittenChat = { agent: 'codex', temp: `${destination}.tmp`, destination }
    await expect(
      publishBotMoveChat({
        source: parent,
        written: entry,
        oldHome: '/a',
        newHome: '/b',
        owned: async () => {}
      })
    ).rejects.toThrow('bot-move-transcript-exists')
    expect(await readFile(destination, 'utf8')).toBe('someone else’s\n')
  })
})
