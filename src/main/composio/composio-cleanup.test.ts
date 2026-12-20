import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import { ComposioBots } from './composio-bots'
import { ComposioCleanup } from './composio-cleanup'

const dirs: string[] = []
afterEach(async () => {
  await removeTempDirs(dirs)
  dirs.length = 0
})

const cleanupIn = (dir: string): ComposioCleanup => new ComposioCleanup(join(dir, 'pending.json'))

const botsWith = (cleanup: ComposioCleanup, botIds: readonly string[]): ComposioBots =>
  new ComposioBots({
    keys: { read: () => 'key', save: () => undefined, clear: () => undefined },
    cliOf: async () => {
      throw new Error('not used')
    },
    botIds: () => botIds,
    onChange: () => undefined,
    cleanup
  })

describe('dropping a pending cleanup entry when its delete never happened', () => {
  it('drops the entry of a bot that is still registered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    dirs.push(dir)
    const cleanup = cleanupIn(dir)
    cleanup.add({ botId: 'bot-1', project: null })
    await botsWith(cleanup, ['bot-1', 'bot-2']).dropPendingCleanup('bot-1')
    expect(cleanup.pending()).toEqual([])
  })

  it('drops only the named bot entry and keeps the others', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    dirs.push(dir)
    const cleanup = cleanupIn(dir)
    cleanup.add({ botId: 'bot-1', project: null })
    cleanup.add({ botId: 'bot-2', project: null })
    await botsWith(cleanup, ['bot-1', 'bot-2']).dropPendingCleanup('bot-2')
    expect(cleanup.pending().map((entry) => entry.botId)).toEqual(['bot-1'])
  })

  it('keeps the entry when the bot is already gone, so the next drain finishes the cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    dirs.push(dir)
    const cleanup = cleanupIn(dir)
    cleanup.add({ botId: 'bot-1', project: null })
    await botsWith(cleanup, []).dropPendingCleanup('bot-1')
    expect(cleanup.pending().map((entry) => entry.botId)).toEqual(['bot-1'])
  })

  it('does nothing without a saved key, keeping the entry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    dirs.push(dir)
    const cleanup = cleanupIn(dir)
    cleanup.add({ botId: 'bot-1', project: null })
    await new ComposioBots({
      keys: { read: () => null, save: () => undefined, clear: () => undefined },
      cliOf: async () => {
        throw new Error('not used')
      },
      botIds: () => ['bot-1'],
      onChange: () => undefined,
      cleanup
    }).dropPendingCleanup('bot-1')
    expect(cleanup.pending().map((entry) => entry.botId)).toEqual(['bot-1'])
  })
})

describe('ComposioCleanup.drop', () => {
  it('drops only while the bot is live, leaving unknown bots to drain', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-composio-cleanup-'))
    dirs.push(dir)
    const cleanup = cleanupIn(dir)
    cleanup.add({ botId: 'bot-1', project: null })
    cleanup.drop('bot-1', () => true)
    expect(cleanup.pending()).toEqual([])
    cleanup.add({ botId: 'bot-1', project: null })
    cleanup.drop('bot-1', () => false)
    expect(cleanup.pending().map((entry) => entry.botId)).toEqual(['bot-1'])
  })
})
