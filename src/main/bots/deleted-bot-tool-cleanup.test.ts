import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import {
  type DeletedBotToolEntry,
  drainDeletedBotTools,
  dropDeletedBotTools,
  endBotToolDeletion,
  listBotToolsForDeletion,
  pendingDeletedBotTools,
  useDeletedBotToolCleanupFile
} from './deleted-bot-tool-cleanup'

let root = ''

/** As the delete handler does: listed, then its delete settles. */
async function listedThenSettled(entry: DeletedBotToolEntry): Promise<void> {
  await listBotToolsForDeletion(entry)
  endBotToolDeletion(entry.botId)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'deleted-bot-tools-'))
  useDeletedBotToolCleanupFile(join(root, 'deleted-bot-tool-cleanup.json'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  useDeletedBotToolCleanupFile(null)
  vi.restoreAllMocks()
  removeTreeSync(root)
})

describe('deleted bot tool cleanup', () => {
  it('keeps one entry per bot, the latest folder winning', async () => {
    await listedThenSettled({ botId: 'a', folder: '/old' })
    await listedThenSettled({ botId: 'b', folder: '/b' })
    await listedThenSettled({ botId: 'a', folder: '/new' })
    expect(await pendingDeletedBotTools()).toEqual([
      { botId: 'b', folder: '/b' },
      { botId: 'a', folder: '/new' }
    ])
    await dropDeletedBotTools('b')
    expect(await pendingDeletedBotTools()).toEqual([{ botId: 'a', folder: '/new' }])
  })

  it('finishes gone bots, skips live ones, and keeps a failed one for the next pass', async () => {
    await listedThenSettled({ botId: 'gone', folder: '/gone' })
    await listedThenSettled({ botId: 'live', folder: '/live' })
    await listedThenSettled({ botId: 'failing', folder: '/failing' })
    const forget = vi.fn(async ({ botId }: DeletedBotToolEntry) => {
      if (botId === 'failing') {
        throw new Error('disk busy')
      }
    })
    const catalog = { hasBot: (botId: string) => botId === 'live', holdsFolder: () => false }
    await drainDeletedBotTools(catalog, forget)
    expect(forget.mock.calls.map(([entry]) => entry.botId)).toEqual(['gone', 'failing'])
    expect((await pendingDeletedBotTools()).map((entry) => entry.botId)).toEqual([
      'live',
      'failing'
    ])

    forget.mockImplementation(async () => {})
    await drainDeletedBotTools(catalog, forget)
    expect((await pendingDeletedBotTools()).map((entry) => entry.botId)).toEqual(['live'])
  })

  it('leaves the sign-ins of a bot whose folder another live bot now holds', async () => {
    const folder = join(root, 'reused')
    mkdirSync(folder, { recursive: true })
    await listedThenSettled({ botId: 'old', folder })
    const forget = vi.fn(async () => {})
    await drainDeletedBotTools(
      { hasBot: () => false, holdsFolder: (held) => held === folder },
      forget
    )
    expect(forget).not.toHaveBeenCalled()
    expect(await pendingDeletedBotTools()).toEqual([])
  })

  it('leaves the sign-ins of a folder whose bot.json names a new bot', async () => {
    const folder = join(root, 'renamed')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'bot.json'), JSON.stringify({ id: 'new-bot' }))
    await listedThenSettled({ botId: 'old', folder })
    const forget = vi.fn(async () => {})
    await drainDeletedBotTools({ hasBot: () => false, holdsFolder: () => false }, forget)
    expect(forget).not.toHaveBeenCalled()
    expect(await pendingDeletedBotTools()).toEqual([])
  })

  it('keeps the entry when a home bot.json cannot be read', async () => {
    const folder = join(root, 'broken')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'bot.json'), 'not json')
    await listedThenSettled({ botId: 'old', folder })
    const forget = vi.fn(async () => {})
    await drainDeletedBotTools({ hasBot: () => false, holdsFolder: () => false }, forget)
    expect(forget).not.toHaveBeenCalled()
    expect(await pendingDeletedBotTools()).toEqual([{ botId: 'old', folder }])
  })

  it('keeps an unreadable list aside instead of treating it as empty', async () => {
    writeFileSync(join(root, 'deleted-bot-tool-cleanup.json'), 'not json')
    expect(await pendingDeletedBotTools()).toEqual([])
    expect(readdirSync(root).some((name) => name.includes('.unreadable-'))).toBe(true)
  })
})
