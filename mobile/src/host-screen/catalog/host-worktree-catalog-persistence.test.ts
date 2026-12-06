import { QueryClient, hashKey } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { orcaQueryStoreKey, type OrcaQueryStoreBackend } from '../../device-store/query-storage'
import {
  createHostQueryPersistence,
  persistedHostQueryKey
} from '../../query/host-query-persistence'
import type { WorktreeCatalogSnapshot } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { withHostWorktreeCatalogHistory } from './host-worktree-catalog-history'
import {
  hostedHostWorktreeCatalogQuery,
  hostWorktreeCatalogKey,
  nativeHostWorktreeCatalogQuery
} from './host-worktree-catalog-query'

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))

const hostId = 'seeded-host'
const key = hostWorktreeCatalogKey(hostId)
const nativeRecord = orcaQueryStoreKey(`q1|worktree.ps@1-${hashKey(key)}`)
const hostedRecord = orcaQueryStoreKey(`q1|worktree.ps@2-${hashKey(key)}`)
const row = {
  worktreeId: 'seed::/seed',
  repoId: 'seed',
  repo: 'Seed',
  branch: 'main',
  displayName: 'Seed',
  path: '/seed',
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null
}
const admitted: WorktreeCatalogSnapshot = {
  snapshotId: 'current',
  worktrees: [row],
  paged: { connection: 'epoch', runtimeId: 'runtime', scope: 'host-list' },
  listing: {
    mode: 'paged',
    enumerated: 1,
    totalCount: 1,
    truncated: false,
    coverage: {
      current: ['local\0seed'],
      lastStored: [],
      unknown: [],
      registrations: [],
      overflow: false
    }
  }
}

it('keeps the native v1 first paint through hosted admission, rollback, fenced restore and TTL', async () => {
  const records = new Map<string, string>()
  let hold: ((value: { status: 'ok'; values: (string | null)[] }) => void) | undefined
  let holdHostedRead = false
  const backend: OrcaQueryStoreBackend = {
    hostId,
    read: async (keys) => {
      if (holdHostedRead && keys.includes(hostedRecord)) {
        holdHostedRead = false
        return new Promise((resolve) => {
          hold = resolve
        })
      }
      return { status: 'ok', values: keys.map((key) => records.get(key) ?? null) }
    },
    write: async (ops) => {
      for (const { key, value } of ops) {
        if (value === null) {
          records.delete(key)
        } else {
          records.set(key, value)
        }
      }
      return { written: true }
    }
  }
  const worlds: ReturnType<typeof open>[] = []
  function open(
    family: typeof hostedHostWorktreeCatalogQuery | typeof nativeHostWorktreeCatalogQuery
  ) {
    const client = new QueryClient()
    const store = createHostQueryPersistence(client, backend)
    const restoreKey = persistedHostQueryKey(family, key)!
    client.getQueryCache().build(client, { queryKey: key, meta: { persist: family.persist } })
    const world = {
      read: () => client.getQueryData<WorktreeCatalogSnapshot>(key),
      restore: () => store.restore([restoreKey]),
      write: async (data: WorktreeCatalogSnapshot) => {
        client.setQueryData(key, data)
        await store.flush()
      },
      close: () => {
        store.stop()
        client.clear()
      }
    }
    worlds.push(world)
    return world
  }

  try {
    const native = open(nativeHostWorktreeCatalogQuery)
    await native.write({ snapshotId: null, worktrees: [row] })
    const nativeBytes = records.get(nativeRecord)
    expect(nativeBytes).toBeTruthy()

    const hosted = open(hostedHostWorktreeCatalogQuery)
    await hosted.restore()
    expect(hosted.read()).toBeUndefined()
    await hosted.write(withHostWorktreeCatalogHistory(admitted, undefined))
    expect(records.get(hostedRecord)).toBeTruthy()
    expect(records.get(nativeRecord)).toBe(nativeBytes)

    const coldNative = open(nativeHostWorktreeCatalogQuery)
    await coldNative.restore()
    expect(coldNative.read()?.worktrees).toEqual([row])

    const fenced = open(hostedHostWorktreeCatalogQuery)
    holdHostedRead = true
    const pending = fenced.restore()
    await vi.waitFor(() => expect(hold).toBeDefined())
    const newer = { ...admitted, snapshotId: 'newer' }
    await fenced.write(withHostWorktreeCatalogHistory(newer, undefined))
    const newerBytes = records.get(hostedRecord)
    hold!({ status: 'ok', values: ['malformed-historical-row'] })
    await pending
    expect(records.get(hostedRecord)).toBe(newerBytes)
    expect(fenced.read()?.snapshotId).toBe('newer')

    await fenced.write({
      ...admitted,
      paged: undefined,
      history: undefined,
      revokeHistory: 'legacy'
    })
    expect(records.has(hostedRecord)).toBe(false)
    expect(records.get(nativeRecord)).toBe(nativeBytes)
    const rollback = open(nativeHostWorktreeCatalogQuery)
    await rollback.restore()
    expect(rollback.read()?.worktrees).toEqual([row])

    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 15 * 24 * 60 * 60 * 1000)
    const expired = open(nativeHostWorktreeCatalogQuery)
    await expired.restore()
    expect(expired.read()).toBeUndefined()
  } finally {
    for (const world of worlds.toReversed()) {
      world.close()
    }
    vi.restoreAllMocks()
  }
})
