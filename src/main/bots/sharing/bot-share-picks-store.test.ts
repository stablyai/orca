import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotSharePicksStore } from './bot-share-picks-store'

const picks = {
  selection: { skills: [], tools: [], schedules: [], eventSuggestions: [], memory: [] },
  setupNote: 'note'
}

function readBots(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, 'utf8')).bots
}

describe('BotSharePicksStore when the file is missing', () => {
  let dir = ''

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('creates the file on the first publish', async () => {
    dir = mkdtempSync(join(tmpdir(), 'orca-share-picks-'))
    const file = join(dir, 'bot-share-picks.json')
    await new BotSharePicksStore(file).set('bot-a', picks)
    expect(readBots(file)['bot-a']).toEqual(picks)
  })
})

// Why: chmod 000 does not block reads on Windows or for root, so the read never fails there.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'BotSharePicksStore when the file cannot be read',
  () => {
    let dir = ''
    let file = ''

    afterEach(() => {
      chmodSync(file, 0o644)
      rmSync(dir, { recursive: true, force: true })
    })

    function lockedStore(): BotSharePicksStore {
      dir = mkdtempSync(join(tmpdir(), 'orca-share-picks-'))
      file = join(dir, 'bot-share-picks.json')
      writeFileSync(file, JSON.stringify({ bots: { 'bot-a': picks } }))
      chmodSync(file, 0o000)
      return new BotSharePicksStore(file)
    }

    it('reads as no picks without rejecting', async () => {
      await expect(lockedStore().get('bot-a')).resolves.toBeNull()
    })

    it('publishes again once the file is readable, keeping the earlier bot', async () => {
      const store = lockedStore()
      await store.set('bot-b', picks)
      chmodSync(file, 0o644)
      await store.set('bot-b', picks)
      expect(readBots(file)).toEqual({ 'bot-a': picks, 'bot-b': picks })
    })
  }
)
