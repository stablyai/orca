import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BOT_MEMORY_SEED, localBotHomeFilesystem as fs, writeBotHome } from './bot-home'
import { botHomeShareOf, shareBotSoulAndMemory } from './bot-home-share'

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-1',
    name: 'Reviewer',
    hostId: 'local',
    folder: 'reviewer',
    folderWorkspaceId: 'fw-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: false },
    members: [],
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const SOUL = '# Atlas\n\nReviews pull requests.\n'
const MEMORY = '# Memory\n\n- 2026-11-01 owner prefers small PRs\n'
const SEED_SOUL = '# Reviewer\n\nReviews docs.\n'

describe('sharing a bot home into a new one', () => {
  let root: string
  let from: string

  /** A new bot's home, seeded as a create writes it. */
  async function seedNewHome(): Promise<string> {
    const to = await mkdtemp(join(root, 'new-'))
    await writeBotHome(fs, to, makeBot(), SEED_SOUL)
    return to
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-share-'))
    from = join(root, 'atlas')
    await writeBotHome(fs, from, makeBot({ id: 'bot-0', name: 'Atlas', folder: 'atlas' }))
    await writeFile(join(from, 'SOUL.md'), SOUL)
    await writeFile(join(from, 'MEMORY.md'), MEMORY)
    await writeFile(join(from, 'memory', 'repos.md'), 'notes\n')
    await mkdir(join(from, 'memory', 'journal'))
    await writeFile(join(from, 'memory', 'journal', '2026-11.md'), 'journal\n')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('gives the new bot its own copies of the soul and memory, and nothing else', async () => {
    const to = await seedNewHome()
    await shareBotSoulAndMemory(fs, { from, soul: true, memory: true }, to)

    expect(await readFile(join(to, 'SOUL.md'), 'utf8')).toBe(SOUL)
    expect(await readFile(join(to, 'MEMORY.md'), 'utf8')).toBe(MEMORY)
    expect(await readFile(join(to, 'memory', 'repos.md'), 'utf8')).toBe('notes\n')
    expect(await readFile(join(to, 'memory', 'journal', '2026-11.md'), 'utf8')).toBe('journal\n')
    expect(await readFile(join(to, 'AGENTS.md'), 'utf8')).toContain('You are Reviewer')
    expect(JSON.parse(await readFile(join(to, 'bot.json'), 'utf8')).id).toBe('bot-1')

    // The two bots write their own files from here on.
    await writeFile(join(to, 'MEMORY.md'), '# Memory\n')
    expect(await readFile(join(from, 'MEMORY.md'), 'utf8')).toBe(MEMORY)
  })

  it('copies only the soul when only the soul is shared', async () => {
    const to = await seedNewHome()
    await shareBotSoulAndMemory(fs, { from, soul: true, memory: false }, to)

    expect(await readFile(join(to, 'SOUL.md'), 'utf8')).toBe(SOUL)
    expect(await readFile(join(to, 'MEMORY.md'), 'utf8')).toBe(BOT_MEMORY_SEED)
    expect(await readdir(join(to, 'memory'))).toEqual([])
  })

  it('copies only the memory when only the memory is shared', async () => {
    const to = await seedNewHome()
    await shareBotSoulAndMemory(fs, { from, soul: false, memory: true }, to)

    expect(await readFile(join(to, 'SOUL.md'), 'utf8')).toBe(SEED_SOUL)
    expect(await readFile(join(to, 'MEMORY.md'), 'utf8')).toBe(MEMORY)
    expect(await readFile(join(to, 'memory', 'repos.md'), 'utf8')).toBe('notes\n')
  })

  it('refuses, seeding left as it was, when the other bot has nothing to share', async () => {
    const to = await seedNewHome()
    await rm(join(from, 'SOUL.md'))
    await expect(shareBotSoulAndMemory(fs, { from, soul: true, memory: true }, to)).rejects.toThrow(
      'to share it'
    )
    expect(await readFile(join(to, 'SOUL.md'), 'utf8')).toBe(SEED_SOUL)
    expect(await readFile(join(to, 'MEMORY.md'), 'utf8')).toBe(BOT_MEMORY_SEED)
  })
})

describe('what a create is asked to share', () => {
  const atlas = makeBot({ id: 'bot-0', name: 'Atlas', folder: 'atlas' })

  it('names the other bot’s home only when something is shared', () => {
    expect(botHomeShareOf([atlas], { botId: 'bot-0', soul: true, memory: false }, 'bots')).toEqual({
      from: join('bots', 'atlas'),
      soul: true,
      memory: false
    })
    expect(
      botHomeShareOf([atlas], { botId: 'bot-0', soul: false, memory: false }, 'bots')
    ).toBeUndefined()
    expect(botHomeShareOf([atlas], undefined, 'bots')).toBeUndefined()
  })

  it('refuses a choice naming a bot that is not there', () => {
    expect(() =>
      botHomeShareOf([atlas], { botId: 'bot-9', soul: true, memory: true }, 'bots')
    ).toThrow('gone')
  })
})
