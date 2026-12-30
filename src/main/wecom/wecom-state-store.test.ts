// State snapshots are validated before they reach the maps, and never overwritten after a bad load.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseWeComState } from './wecom-state-codec'
import { WeComStateStore } from './wecom-state-store'

describe('WeCom state files', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-wecom-state-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('drops records with unusable fields instead of asserting their types', () => {
    const snapshot = parseWeComState(
      JSON.stringify({
        version: 1,
        seenMessages: [
          { wecomBotId: 'bot_1', msgId: { toString: null }, seenAt: 100 },
          { wecomBotId: 'bot_1', msgId: 'm1', seenAt: 100 }
        ],
        seenPeople: [{ wecomBotId: 'bot_1', userId: 'u1', lastSeenAt: 'yesterday' }],
        places: [
          {
            wecomBotId: 'bot_1',
            externalId: 'e1',
            chatType: 'room',
            target: 'u1',
            updatedAt: 100
          }
        ]
      })
    )
    expect(snapshot).toMatchObject({
      seenMessages: [{ wecomBotId: 'bot_1', msgId: 'm1', seenAt: 100 }],
      seenPeople: [],
      places: []
    })
  })

  it('leaves the saved file alone when its snapshot cannot be read', async () => {
    const path = join(dir, 'state.json')
    const newer = JSON.stringify({ version: 2, seenMessages: [], seenPeople: [], places: [] })
    writeFileSync(path, newer)
    const store = new WeComStateStore(path)
    await store.load()
    expect(store.failure).toBe('newer')
    store.markMessageSeen('bot_1', 'm1')
    await store.flush()
    expect(readFileSync(path, 'utf8')).toBe(newer)
    await expect(store.flush({ throwOnError: true })).rejects.toThrow('not loaded')
  })

  it('settles the last write before close returns', async () => {
    const path = join(dir, 'state.json')
    const store = new WeComStateStore(path)
    await store.load()
    store.markMessageSeen('bot_1', 'm1')
    await store.close()
    expect(readFileSync(path, 'utf8')).toContain('m1')
  })
})
