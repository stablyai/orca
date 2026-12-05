import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { useBotToolCredentialsRoot } from './bot-tool-credentials'
import {
  drainDeletedBotTools,
  dropDeletedBotTools,
  listBotToolsForDeletion,
  pendingDeletedBotTools
} from './deleted-bot-tool-cleanup'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'deleted-bot-tools-'))
  useBotToolCredentialsRoot(root)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  useBotToolCredentialsRoot(null)
  vi.restoreAllMocks()
  removeTreeSync(root)
})

describe('deleted bot tool cleanup', () => {
  it('keeps one entry per bot, the latest folder winning', () => {
    listBotToolsForDeletion({ botId: 'a', folder: '/old' })
    listBotToolsForDeletion({ botId: 'b', folder: '/b' })
    listBotToolsForDeletion({ botId: 'a', folder: '/new' })
    expect(pendingDeletedBotTools()).toEqual([
      { botId: 'b', folder: '/b' },
      { botId: 'a', folder: '/new' }
    ])
    dropDeletedBotTools('b')
    expect(pendingDeletedBotTools()).toEqual([{ botId: 'a', folder: '/new' }])
  })

  it('finishes gone bots, skips live ones, and keeps a failed one for the next pass', async () => {
    listBotToolsForDeletion({ botId: 'gone', folder: '/gone' })
    listBotToolsForDeletion({ botId: 'live', folder: '/live' })
    listBotToolsForDeletion({ botId: 'failing', folder: '/failing' })
    const forget = vi.fn(async ({ botId }: { botId: string }) => {
      if (botId === 'failing') {
        throw new Error('disk busy')
      }
    })
    await drainDeletedBotTools((botId) => botId === 'live', forget)
    expect(forget.mock.calls.map(([entry]) => entry.botId)).toEqual(['gone', 'failing'])
    expect(pendingDeletedBotTools().map((entry) => entry.botId)).toEqual(['live', 'failing'])

    forget.mockImplementation(async () => {})
    await drainDeletedBotTools((botId) => botId === 'live', forget)
    expect(pendingDeletedBotTools().map((entry) => entry.botId)).toEqual(['live'])
  })
})
