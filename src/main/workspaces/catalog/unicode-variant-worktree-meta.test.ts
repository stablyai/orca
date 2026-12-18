import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { adoptUnicodeVariantWorktreeMeta } from './unicode-variant-worktree-meta'

const NFD = 'ア\u30d5\u309aリ'
const NFC = 'ア\u30d7リ'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })

describe('adoptUnicodeVariantWorktreeMeta shared metadata read and empty-listing guard', () => {
  const realPlatform = process.platform

  beforeEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-unicode-index-'))
  })

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('does not mark a repo ASCII-checked on an empty worktree listing (STA-21768)', () => {
    const store = createStore()
    const repo = makeRepo({ id: 'repo-1', path: '/v/repo' })
    store.addRepo(repo)
    const nfdId = `repo-1::/v/${NFD}/task`
    const nfcId = `repo-1::/v/${NFC}/task`
    store.setWorktreeMeta(local(nfdId), { displayName: 'Old task' })

    // Initial empty listing must not permanently suppress adoption.
    expect(adoptUnicodeVariantWorktreeMeta(store, repo, [])).toBe(false)

    // Subsequent non-empty listing must still adopt the NFD metadata.
    expect(
      adoptUnicodeVariantWorktreeMeta(store, repo, [
        { path: '/v/repo' },
        { path: `/v/${NFC}/task` }
      ])
    ).toBe(true)
    expect(store.getWorktreeMetaForHost(nfcId, 'local')?.displayName).toBe('Old task')
    expect(store.getWorktreeMetaForHost(nfdId, 'local')).toBeUndefined()
  })

  it('adopts stale metadata that arrives after an earlier turn scanned the store', async () => {
    const store = createStore()
    const first = makeRepo({ id: 'repo-1', path: '/v/repo-1' })
    store.addRepo(first)
    expect(adoptUnicodeVariantWorktreeMeta(store, first, [{ path: `/v/${NFC}/a` }])).toBe(false)
    await new Promise((resolve) => setImmediate(resolve))

    // A project imported later brings metadata saved under the old spelling.
    const imported = makeRepo({ id: 'repo-2', path: '/v/repo-2' })
    store.addRepo(imported)
    store.setWorktreeMeta(local(`repo-2::/v/${NFD}/b`), { displayName: 'Imported' })

    expect(adoptUnicodeVariantWorktreeMeta(store, imported, [{ path: `/v/${NFC}/b` }])).toBe(true)
    expect(store.getWorktreeMetaForHost(`repo-2::/v/${NFC}/b`, 'local')?.displayName).toBe(
      'Imported'
    )
  })

  it('reads local host metadata once for every cold non-ASCII repo listed in a turn (STA-21767)', () => {
    const store = createStore()
    const repos = ['repo-1', 'repo-2', 'repo-3', 'repo-4'].map((id) => {
      const repo = makeRepo({ id, path: `/v/${id}` })
      store.addRepo(repo)
      return repo
    })
    store.setWorktreeMeta(local(`repo-1::/v/${NFD}/a`), { displayName: 'Task A' })
    store.setWorktreeMeta(local(`repo-3::/v/${NFD}/c`), { displayName: 'Task C' })

    // Hold the clock so a slow machine cannot spend the turn's adoption budget between repos.
    vi.spyOn(performance, 'now').mockReturnValue(0)
    const hostScans = vi.spyOn(store, 'getAllWorktreeMetaForHost')
    const fullScans = vi.spyOn(store, 'getAllWorktreeMeta')

    expect(adoptUnicodeVariantWorktreeMeta(store, repos[0], [{ path: `/v/${NFC}/a` }])).toBe(true)
    expect(adoptUnicodeVariantWorktreeMeta(store, repos[1], [{ path: `/v/${NFC}/b` }])).toBe(false)
    expect(adoptUnicodeVariantWorktreeMeta(store, repos[2], [{ path: `/v/${NFC}/c` }])).toBe(true)
    expect(adoptUnicodeVariantWorktreeMeta(store, repos[3], [{ path: `/v/${NFC}/d` }])).toBe(false)

    expect(hostScans).toHaveBeenCalledTimes(1)
    expect(hostScans).toHaveBeenCalledWith('local', undefined)
    expect(fullScans).not.toHaveBeenCalled()
    expect(store.getWorktreeMetaForHost(`repo-1::/v/${NFC}/a`, 'local')?.displayName).toBe('Task A')
    expect(store.getWorktreeMetaForHost(`repo-3::/v/${NFC}/c`, 'local')?.displayName).toBe('Task C')
  })
})
