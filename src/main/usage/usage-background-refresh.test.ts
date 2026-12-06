import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { UsageProviderStoreLifecycle } from './provider-lifecycle/usage-provider-store-lifecycle'
import type { UsageProviderStoreState } from './provider-lifecycle/usage-provider-store-contract'
import { createTestUsageStoreHost } from './usage-store-host-test-fixture'
import { UsageBackgroundRefresh } from './usage-background-refresh'

type State = UsageProviderStoreState<'processedFiles'>
const initial = (enabled: boolean): State => ({
  schemaVersion: 1,
  worktreeFingerprint: null,
  processedFiles: [],
  sessions: [],
  dailyAggregates: [{ day: '2026-12-05', tokens: 10 }],
  scanState: {
    enabled,
    lastScanStartedAt: null,
    lastScanCompletedAt: 1,
    lastScanError: null
  }
})

class Store extends UsageProviderStoreLifecycle<'processedFiles', State, 'hasData'> {
  constructor(dir: string, scan: () => Promise<Pick<State, 'sessions' | 'dailyAggregates'>>) {
    super(createTestUsageStoreHost({ userDataPath: dir }), {
      logTag: '[background-test]',
      resolveCacheFile: () => join(dir, 'orca-claude-usage.json'),
      createDefaultState: () => initial(false),
      normalizeState: (state) => state,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasData',
      scan,
      splitCacheFile: async () => {
        throw new Error('Compact reports must not split source history')
      }
    })
  }

  async invoke(method: string, params: unknown): Promise<unknown> {
    await this.whenLoaded()
    if (method === 'claudeUsage:getScanState') {
      return this.getScanState()
    }
    if (method === 'claudeUsage:refresh') {
      expect(params).toEqual({ force: false })
      return this.refresh(false)
    }
    throw new Error(`Background collection must not read history: ${method}`)
  }
}

const roots: string[] = []
const owners: UsageBackgroundRefresh[] = []
afterEach(async () => {
  owners.splice(0).forEach((owner) => owner.stop())
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function directory(enabled = true): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-usage-background-'))
  roots.push(dir)
  await writeFile(join(dir, 'orca-claude-usage.json'), JSON.stringify(initial(enabled)))
  return dir
}

function owner(dir: string, invoke: Store['invoke']): UsageBackgroundRefresh {
  const result = new UsageBackgroundRefresh(dir, invoke)
  owners.push(result)
  return result
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

it('collects into the existing persisted cache without a view and coalesces concurrent sweeps', async () => {
  const dir = await directory()
  const scanning = deferred()
  const finish = deferred()
  let scans = 0
  const store = new Store(dir, async () => {
    scans += 1
    scanning.resolve()
    await finish.promise
    return { sessions: [], dailyAggregates: [{ day: '2026-12-06', tokens: 42 }] }
  })
  const background = owner(dir, store.invoke.bind(store))
  const first = background.sweep()
  await scanning.promise
  const concurrent = background.sweep()
  expect(first).toBe(concurrent)
  expect(store.getScanState()).toMatchObject({ isScanning: true, hasData: true })
  expect(
    JSON.parse(await readFile(join(dir, 'orca-claude-usage.json'), 'utf8')).dailyAggregates
  ).toEqual([{ day: '2026-12-05', tokens: 10 }])
  finish.resolve()
  await first
  await background.sweep()
  expect(scans).toBe(1)
  expect(
    JSON.parse(await readFile(join(dir, 'orca-claude-usage.json'), 'utf8')).dailyAggregates
  ).toEqual([{ day: '2026-12-06', tokens: 42 }])
})

it('does not admit a late scan after its owner stops or replaces it', async () => {
  const dir = await directory()
  const admitted = deferred()
  const release = deferred()
  let scans = 0
  const store = new Store(dir, async () => {
    scans += 1
    return { sessions: [], dailyAggregates: [{ day: '2026-12-06', tokens: 42 }] }
  })
  const old = owner(dir, async (method, params) => {
    const result = await store.invoke(method, params)
    admitted.resolve()
    await release.promise
    return result
  })
  const late = old.sweep()
  await admitted.promise
  old.stop()
  const replacement = owner(dir, store.invoke.bind(store))
  await replacement.sweep()
  const persisted = await readFile(join(dir, 'orca-claude-usage.json'), 'utf8')
  release.resolve()
  await late
  await old.sweep()
  expect(scans).toBe(1)
  expect(await readFile(join(dir, 'orca-claude-usage.json'), 'utf8')).toBe(persisted)
})

it('keeps disabled reports asleep until their persisted opt-in changes', async () => {
  const dir = await directory(false)
  let scans = 0
  const store = new Store(dir, async () => {
    scans += 1
    return { sessions: [], dailyAggregates: [{ day: '2026-12-06', tokens: 42 }] }
  })
  const background = owner(dir, store.invoke.bind(store))
  await background.sweep()
  await background.sweep()
  expect(scans).toBe(0)
  await store.setEnabled(true)
  await background.sweep()
  expect(scans).toBe(1)
  expect(store.getScanState()).toMatchObject({ enabled: true, isScanning: false })
})
