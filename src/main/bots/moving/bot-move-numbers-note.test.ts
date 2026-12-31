import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { localBotHomeFilesystem, writeBotHome } from '../workspaces/bot-home'
import { resetBotMoveHome } from './bot-move-home'
import { writeBotMoveNumbersNote } from './bot-move-numbers-note'

let home: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'bot-move-note-'))
})

afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

const at = new Date('2026-12-23T12:00:00Z')

describe('the moved bot’s numbers note', () => {
  it('keeps the old and new numbers in memory, and writes nothing when none changed', async () => {
    expect(
      await writeBotMoveNumbersNote(home, { source: 'Work Laptop', at, numbers: { 1: 1, 2: 2 } })
    ).toBeNull()
    expect(await readdir(home)).toEqual([])

    const name = await writeBotMoveNumbersNote(home, {
      source: 'Work Laptop',
      at,
      numbers: { 1: 1, 2: 8, 5: 9 }
    })
    expect(name).toBe('memory/2026-12-23-moved-from-work-laptop.md')
    const text = await readFile(join(home, name!), 'utf8')
    expect(text).toContain('Moved from Work Laptop on 2026-12-23')
    expect(text).toContain('- #2 → #8\n- #5 → #9\n')
    expect(text).not.toContain('#1 →')
  })

  it('never overwrites a note already there, so a bot that moves twice keeps both lists', async () => {
    await mkdir(join(home, 'memory'))
    await writeFile(join(home, 'memory', '2026-12-23-moved-from-a.md'), 'the bot’s own\n')
    const first = await writeBotMoveNumbersNote(home, { source: 'a', at, numbers: { 1: 4 } })
    const second = await writeBotMoveNumbersNote(home, { source: 'a', at, numbers: { 4: 7 } })
    expect([first, second]).toEqual([
      'memory/2026-12-23-moved-from-a-2.md',
      'memory/2026-12-23-moved-from-a-3.md'
    ])
    expect(await readFile(join(home, 'memory', '2026-12-23-moved-from-a.md'), 'utf8')).toBe(
      'the bot’s own\n'
    )
    expect(await readFile(join(home, first!), 'utf8')).toContain('#1 → #4')
    expect(await readFile(join(home, second!), 'utf8')).toContain('#4 → #7')
  })

  it('goes with the rest when a failed unpack resets the home', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    const bot = {
      id: 'bot-1',
      name: 'Reviewer',
      agent: 'claude',
      avatar: null,
      members: []
    } as unknown as Bot
    await writeBotHome(localBotHomeFilesystem, home, bot)
    const name = await writeBotMoveNumbersNote(home, { source: 'a', at, numbers: { 1: 2 } })
    await resetBotMoveHome(bot, home)
    expect(await readdir(join(home, 'memory'))).not.toContain(name!.slice('memory/'.length))
  })
})
