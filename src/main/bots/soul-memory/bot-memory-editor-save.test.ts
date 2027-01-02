import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import type { BotMemoryChange } from '#shared/bot-memory-lines'
import type { BotMemoryAuthor } from '#shared/bots/soul-memory/bot-memory-history'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botHomeEditorSave } from './bot-memory-editor-save'
import { NO_BOT_MEMORY_HISTORY } from './bot-memory-history'
import { createBotMemoryRecord } from './bot-memory-record'
import { BotSoulRecord } from './bot-soul-record'

const { readdir, realpath } = vi.hoisted(() => ({ readdir: vi.fn(), realpath: vi.fn() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  readdir.mockImplementation(actual.readdir)
  realpath.mockImplementation(actual.realpath)
  return { ...actual, readdir, realpath }
})

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-bots-root-')))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const host = (botsRoot: string) => {
  const change = vi.fn(async () => ({ added: [], removed: [] }))
  return {
    change,
    host: {
      bots: () => [{ id: 'bot-1', folder: 'scout' }],
      botsRoot: () => botsRoot,
      fs: localBotHomeFilesystem,
      record: { change, started: () => {} },
      soul: new BotSoulRecord(localBotHomeFilesystem)
    }
  }
}

it('records a save made before any chat read MEMORY.md as the owner taking the line out', async () => {
  mkdirSync(join(dir, 'cold', 'scout'), { recursive: true })
  const path = join(dir, 'cold', 'scout', 'MEMORY.md')
  writeFileSync(path, '- keep\n- drop\n')
  const rows: { by: BotMemoryAuthor; change: BotMemoryChange }[] = []
  const record = createBotMemoryRecord(localBotHomeFilesystem, {
    ...NO_BOT_MEMORY_HISTORY,
    append: async (_botId, by, change) => void rows.push({ by, change })
  })

  const saved = await botHomeEditorSave(path, { ...host(join(dir, 'cold')).host, record })
  writeFileSync(path, '- keep\n')
  saved?.('- keep\n')
  await record.after('bot-1', async () => undefined)

  expect(rows).toEqual([
    {
      by: { kind: 'owner' },
      change: { added: [], removed: [expect.objectContaining({ line: '- drop' })] }
    }
  ])
})

it('leaves the file as a later save wrote it when an earlier save is recorded after it', async () => {
  mkdirSync(join(dir, 'later', 'scout'), { recursive: true })
  const path = join(dir, 'later', 'scout', 'MEMORY.md')
  const [both, one] = ['- a\n- b\n', '- a\n']
  writeFileSync(path, both)
  const record = createBotMemoryRecord(localBotHomeFilesystem)
  const save = () => botHomeEditorSave(path, { ...host(join(dir, 'later')).host, record })

  // An overwrite and a save both read the file; the save lands first, the overwrite last.
  const [overwrite, earlier] = [await save(), await save()]
  writeFileSync(path, one)
  writeFileSync(path, both)
  earlier?.(one)
  overwrite?.(both)
  await record.after('bot-1', async () => undefined)

  expect(readFileSync(path, 'utf8')).toBe(both)
})

it('knows a bot home that is itself a symlink by its resolved path', async () => {
  mkdirSync(join(dir, 'linked', 'storage', 'scout'), { recursive: true })
  writeFileSync(join(dir, 'linked', 'storage', 'scout', 'MEMORY.md'), '- old\n')
  symlinkSync(join(dir, 'linked', 'storage', 'scout'), join(dir, 'linked', 'scout'), 'junction')
  const { change, host: linked } = host(join(dir, 'linked'))

  const saved = await botHomeEditorSave(
    join(dir, 'linked', 'storage', 'scout', 'MEMORY.md'),
    linked
  )
  saved?.('- new\n')

  expect(change).toHaveBeenCalledWith(
    'bot-1',
    join(dir, 'linked', 'scout'),
    { kind: 'owner' },
    expect.any(Function)
  )
})

it('keeps an owner removal that a later save kept when a turn end put the line back', async () => {
  mkdirSync(join(dir, 'two', 'scout'), { recursive: true })
  const path = join(dir, 'two', 'scout', 'MEMORY.md')
  writeFileSync(path, '- a\n- b\n')
  const record = createBotMemoryRecord(localBotHomeFilesystem)
  const save = () => botHomeEditorSave(path, { ...host(join(dir, 'two')).host, record })
  let release = (): void => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  const turnEnd = record.after('bot-1', async () => {
    await released
    writeFileSync(path, '- a\n- b\n- c\n')
    return undefined
  })

  // One save takes `b` out, a later one adds `c`, and then a turn end puts `b` back.
  const first = await save()
  writeFileSync(path, '- a\n')
  first?.('- a\n')
  const second = await save()
  writeFileSync(path, '- a\n- c\n')
  second?.('- a\n- c\n')
  release()
  await turnEnd
  await record.after('bot-1', async () => undefined)

  expect(readFileSync(path, 'utf8')).toBe('- a\n- c\n')
})
