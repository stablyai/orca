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

    it('publishes again once the file is readable, keeping the earlier bot', async () => {
      const store = lockedStore()
      await store.set('bot-b', picks)
      chmodSync(file, 0o644)
      await store.set('bot-b', picks)
      expect(readBots(file)).toEqual({ 'bot-a': picks, 'bot-b': picks })
    })
  }
)
