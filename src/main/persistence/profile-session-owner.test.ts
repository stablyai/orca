import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from './loading-store/store'
import { closeTestStores, createSqliteTestStore } from './persistence-test-harness'
import { makeSwappableStore, swapStore } from './loading-store/store-swap'
import { assertWindowSessionOwner } from './profile-session-owner'

const directory = mkdtempSync(join(tmpdir(), 'orca-window-session-owner-'))
afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

describe('window session owner fence', () => {
  it('rejects outgoing writes after swapping and after returning to the same profile', async () => {
    const a = createSqliteTestStore(Store, {
      dataFile: join(directory, 'A', 'orca-data.json'),
      profileId: 'A'
    })
    const b = createSqliteTestStore(Store, {
      dataFile: join(directory, 'B', 'orca-data.json'),
      profileId: 'B'
    })
    const live = makeSwappableStore(a)
    const outgoing = live.getProfileSessionOwner()
    assertWindowSessionOwner(live, outgoing)
    live.patchWorkspaceSession({ activeRepoId: 'only-a' })
    await live.flushPendingOrThrowAsync()
    swapStore(b)
    expect(() => assertWindowSessionOwner(live, outgoing)).toThrow('stale_profile_session_write')
    expect(() => assertWindowSessionOwner(live, undefined)).toThrow('stale_profile_session_write')
    await b.flushPendingOrThrowAsync()
    expect(b.getWorkspaceSession().activeRepoId).toBeNull()
    await a.freezeWritesAsync()
    const returned = createSqliteTestStore(Store, {
      dataFile: join(directory, 'A', 'orca-data.json'),
      profileId: 'A'
    })
    swapStore(returned)
    expect(() => assertWindowSessionOwner(live, outgoing)).toThrow('stale_profile_session_write')
    assertWindowSessionOwner(live, live.getProfileSessionOwner())
    expect(returned.getWorkspaceSession().activeRepoId).toBe('only-a')
  })
})
