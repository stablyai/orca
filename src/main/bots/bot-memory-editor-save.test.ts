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
import type { BotMemoryChange } from '../../shared/bot-memory-lines'
import type { BotMemoryAuthor } from '../../shared/bots/soul-memory/bot-memory-history'
import { localBotHomeFilesystem } from './bot-home'
import { botMemoryEditorSave, heldBotMemorySaves } from './bot-memory-editor-save'
import { NO_BOT_MEMORY_HISTORY } from './bot-memory-history'
import { createBotMemoryRecord } from './bot-memory-record'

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
      record: { change, started: () => {} }
    }
  }
}

it('knows a bot home through a symlinked bots root by its resolved path', async () => {
  mkdirSync(join(dir, 'real', 'scout'), { recursive: true })
  writeFileSync(join(dir, 'real', 'scout', 'MEMORY.md'), '- old\n')
  symlinkSync(join(dir, 'real'), join(dir, 'link'), 'junction')
  const { change, host: linked } = host(join(dir, 'link'))

  const saved = await botMemoryEditorSave(join(dir, 'real', 'scout', 'MEMORY.md'), linked)
  saved?.('- new\n')

  expect(change).toHaveBeenCalledWith(
    'bot-1',
    join(dir, 'link', 'scout'),
    { kind: 'owner' },
    expect.any(Function)
  )
})

it('records nothing when the file it replaces cannot be read', async () => {
  const { host: missing } = host(join(dir, 'none'))

  expect(await botMemoryEditorSave(join(dir, 'none', 'scout', 'MEMORY.md'), missing)).toBeNull()
})

it('records a save made before any chat read MEMORY.md as the owner taking the line out', async () => {
  mkdirSync(join(dir, 'cold', 'scout'), { recursive: true })
  const path = join(dir, 'cold', 'scout', 'MEMORY.md')
  writeFileSync(path, '- keep\n- drop\n')
  const rows: { by: BotMemoryAuthor; change: BotMemoryChange }[] = []
  const record = createBotMemoryRecord(localBotHomeFilesystem, {
    ...NO_BOT_MEMORY_HISTORY,
    append: async (_botId, by, change) => void rows.push({ by, change })
  })

  const saved = await botMemoryEditorSave(path, { ...host(join(dir, 'cold')).host, record })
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
  const save = () => botMemoryEditorSave(path, { ...host(join(dir, 'later')).host, record })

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

  const saved = await botMemoryEditorSave(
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

it('takes a line out again when a turn end queued ahead of the save put it back', async () => {
  mkdirSync(join(dir, 'turn', 'scout'), { recursive: true })
  const path = join(dir, 'turn', 'scout', 'MEMORY.md')
  const [both, one] = ['- a\n- b\n', '- a\n']
  writeFileSync(path, both)
  const record = createBotMemoryRecord(localBotHomeFilesystem)
  let release = (): void => {}
  const released = new Promise<void>((resolve) => (release = resolve))

  const saved = await botMemoryEditorSave(path, { ...host(join(dir, 'turn')).host, record })
  writeFileSync(path, one)
  // A turn end already on the bot's queue puts back the line the save took out.
  const turnEnd = record.after('bot-1', async () => {
    await released
    writeFileSync(path, both)
    return undefined
  })
  saved?.(one)
  release()
  await turnEnd
  await record.after('bot-1', async () => undefined)

  expect(readFileSync(path, 'utf8')).toBe(one)
})

it('keeps an owner removal that a later save kept when a turn end put the line back', async () => {
  mkdirSync(join(dir, 'two', 'scout'), { recursive: true })
  const path = join(dir, 'two', 'scout', 'MEMORY.md')
  writeFileSync(path, '- a\n- b\n')
  const record = createBotMemoryRecord(localBotHomeFilesystem)
  const save = () => botMemoryEditorSave(path, { ...host(join(dir, 'two')).host, record })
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

it('resolves no bot home to match a bot MEMORY.md, or any other one, when no home is a symlink', async () => {
  mkdirSync(join(dir, 'plain', 'scout'), { recursive: true })
  writeFileSync(join(dir, 'plain', 'scout', 'MEMORY.md'), '- old\n')
  const homes = ['scout', 'atlas', 'pilot'].map((folder) => join(dir, 'plain', folder))
  const bots = ['scout', 'atlas', 'pilot'].map((folder, index) => ({ id: `bot-${index}`, folder }))
  const plain = { ...host(join(dir, 'plain')).host, bots: () => bots }
  realpath.mockClear()

  expect(await botMemoryEditorSave(join(dir, 'plain', 'scout', 'MEMORY.md'), plain)).not.toBeNull()
  expect(realpath).not.toHaveBeenCalled()
  expect(await botMemoryEditorSave(join(dir, 'notes', 'MEMORY.md'), plain)).toBeNull()
  expect(realpath).toHaveBeenCalledTimes(1)
  for (const home of homes) {
    expect(realpath).not.toHaveBeenCalledWith(home)
  }
})

it('holds no saved text once the latest save of a MEMORY.md is recorded', async () => {
  mkdirSync(join(dir, 'held', 'scout'), { recursive: true })
  const path = join(dir, 'held', 'scout', 'MEMORY.md')
  writeFileSync(path, '- a\n- b\n')
  const record = createBotMemoryRecord(localBotHomeFilesystem)
  const save = () => botMemoryEditorSave(path, { ...host(join(dir, 'held')).host, record })

  const [first, second] = [await save(), await save()]
  writeFileSync(path, '- a\n')
  first?.('- a\n')
  second?.('- a\n')
  expect(heldBotMemorySaves()).toBe(1)
  await record.after('bot-1', async () => undefined)

  expect(heldBotMemorySaves()).toBe(0)
})

it('still knows a symlinked bot home when the bots root cannot be listed', async () => {
  mkdirSync(join(dir, 'unlisted', 'storage', 'scout'), { recursive: true })
  writeFileSync(join(dir, 'unlisted', 'storage', 'scout', 'MEMORY.md'), '- old\n')
  symlinkSync(join(dir, 'unlisted', 'storage', 'scout'), join(dir, 'unlisted', 'scout'), 'junction')
  readdir.mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))

  const saved = await botMemoryEditorSave(
    join(dir, 'unlisted', 'storage', 'scout', 'MEMORY.md'),
    host(join(dir, 'unlisted')).host
  )

  expect(saved).not.toBeNull()
})
