import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as secureWrite from '#shared/secure-storage/secure-file-async-write'
import {
  newSharedBotHostEntry,
  SHARED_BOT_HOSTS_FILENAME,
  SharedBotHostStore,
  type SharedBotHostEntry
} from './shared-bot-host-store'
import { applySharedBotMine } from './shared-bot-mine-apply'
import type { MineShare } from './shared-bot-pairing'

describe('applying a share-list refresh to the recipient store', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'shared-bot-mine-apply-'))
    dirs.push(dir)
    return dir
  }

  function makeShare(
    shareId: string,
    botName: string,
    ownerName: string,
    extra: Partial<MineShare> = {}
  ): MineShare {
    return {
      shareId,
      botId: `agent-${shareId}`,
      botName,
      ownerName,
      hostOnline: true,
      state: 'ready',
      held: [],
      ...extra
    }
  }

  const keepAllHeld = {
    applyMine: () => {},
    settle: (held: SharedBotHostEntry['held']) => [...held]
  }

  it('preserves a put between two refreshes without losing it or reordering the store', async () => {
    const dir = tempDir()
    const shares: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya')
    ]
    const entries = shares.map((share) => ({ ...newSharedBotHostEntry(share), account: 'bea' }))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi.spyOn(secureWrite, 'writeSecureFileAsync')
    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, shares, 1, 'bea')
    store.put({ ...store.get('share-1')!, acceptedAt: 500 })
    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, shares, 2, 'bea')
    await store.flushed()

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(store.get('share-1')?.acceptedAt).toBe(500)
    expect(store.list().map((entry) => entry.shareId)).toEqual(['share-1', 'share-2', 'share-3'])

    const reloaded = new SharedBotHostStore(dir)
    await reloaded.load()
    expect(reloaded.get('share-1')?.acceptedAt).toBe(500)
    expect(reloaded.list().map((entry) => entry.shareId)).toEqual(['share-1', 'share-2', 'share-3'])
  })

  it('retries a transiently failed write on the next unchanged refresh, then stops writing once saved', async () => {
    const dir = tempDir()
    const initial: MineShare[] = [
      makeShare('share-1', 'Kestrel', 'Maren'),
      makeShare('share-2', 'Lantern', 'Devon'),
      makeShare('share-3', 'Compass', 'Priya')
    ]
    const entries = initial.map((share) => newSharedBotHostEntry(share))
    writeFileSync(
      join(dir, SHARED_BOT_HOSTS_FILENAME),
      JSON.stringify({ v: 1, shares: entries, declined: [] })
    )

    const store = new SharedBotHostStore(dir)
    await store.load()

    const writeSpy = vi
      .spyOn(secureWrite, 'writeSecureFileAsync')
      .mockRejectedValueOnce(new Error('transient write failure'))
    const refreshed = initial.map((share) =>
      share.shareId === 'share-2' ? { ...share, botName: 'Sundial' } : share
    )

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 1, 'bea')
    await store.flushed()
    expect(writeSpy).toHaveBeenCalledTimes(1)

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 2, 'bea')
    await store.flushed()
    expect(writeSpy).toHaveBeenCalledTimes(2)

    const reloaded = new SharedBotHostStore(dir)
    await reloaded.load()
    expect(reloaded.get('share-2')?.botName).toBe('Sundial')
    // Whose they are is in that same write, so no crash leaves keys under another account.
    expect(reloaded.list().map((entry) => entry.account)).toEqual(['bea', 'bea', 'bea'])

    applySharedBotMine({ store, held: keepAllHeld, closeLink: () => {} }, refreshed, 3, 'bea')
    await store.flushed()
    expect(writeSpy).toHaveBeenCalledTimes(2)
  })
})
