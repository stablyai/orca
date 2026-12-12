import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createUsageService } from '../../backend/usage-service'
import { serializeClaudeUsageReport } from '../../claude-usage/persisted-usage-report'
import type { ClaudeUsagePersistedState } from '../../claude-usage/types'
import { createTestUsageStoreHost } from '../usage-store-host-test-fixture'
import type { UsageProviderStoreState } from './usage-provider-store-contract'
import { UsageProviderStoreLifecycle } from './usage-provider-store-lifecycle'

const fsCalls = vi.hoisted((): { reads: string[]; stats: string[] } => ({
  reads: [],
  stats: []
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      fsCalls.reads.push(String(args[0]))
      return actual.readFile(...args)
    },
    stat: (...args: Parameters<typeof actual.stat>) => {
      fsCalls.stats.push(String(args[0]))
      return actual.stat(...args)
    }
  }
})

type TestState = UsageProviderStoreState<'processedFiles'>

function defaultTestState(): TestState {
  return {
    schemaVersion: 1,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [],
    dailyAggregates: [],
    scanState: {
      enabled: false,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
}

class TestUsageStore extends UsageProviderStoreLifecycle<'processedFiles', TestState, 'hasData'> {
  readonly splitCalls: string[] = []
  readonly scanCalls: number[] = []

  constructor(cacheFile: string, userDataPath: string, options: { oversizeBytes?: boolean } = {}) {
    const splitCalls: string[] = []
    const scanCalls: number[] = []
    super(createTestUsageStoreHost({ userDataPath }), {
      logTag: '[test-usage]',
      resolveCacheFile: () => cacheFile,
      createDefaultState: defaultTestState,
      normalizeState: (state) => state,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasData',
      scan: async () => {
        scanCalls.push(scanCalls.length + 1)
        return { sessions: [], dailyAggregates: [] }
      },
      splitCacheFile: async (request) => {
        splitCalls.push(request.cacheFile)
        return {
          reportText: JSON.stringify({
            ...defaultTestState(),
            scanState: {
              ...defaultTestState().scanState,
              enabled: true,
              lastScanCompletedAt: 1234
            }
          }),
          migrated: options.oversizeBytes === true,
          reportIntegrityVerified: false
        }
      }
    })
    this.splitCalls = splitCalls
    this.scanCalls = scanCalls
  }

  getSnapshotState(): TestState {
    return this.state
  }
}

const roots: string[] = []

beforeEach(() => {
  fsCalls.reads.length = 0
  fsCalls.stats.length = 0
})

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-usage-lifecycle-'))
  roots.push(dir)
  return dir
}

describe('UsageProviderStoreLifecycle lazy load and async read', () => {
  it('defers disk reads from constructor until first query or whenLoaded', async () => {
    const dir = makeTempDir()
    const cacheA = join(dir, 'provider-a.json')
    const cacheB = join(dir, 'provider-b.json')
    const persisted: TestState = {
      ...defaultTestState(),
      sessions: [{ id: 's1' }],
      scanState: {
        enabled: true,
        lastScanStartedAt: 100,
        lastScanCompletedAt: 200,
        lastScanError: null
      }
    }
    writeFileSync(cacheA, JSON.stringify(persisted))
    writeFileSync(cacheB, JSON.stringify(persisted))

    const storeA = new TestUsageStore(cacheA, dir)
    const storeB = new TestUsageStore(cacheB, dir)

    expect(fsCalls.stats).toEqual([])
    expect(fsCalls.reads).toEqual([])

    await storeA.whenLoaded()

    expect(fsCalls.stats).toEqual([cacheA])
    expect(fsCalls.reads).toEqual([cacheA])
    expect(storeA.getScanState()).toMatchObject({ enabled: true, hasData: true })

    // Flushing an unqueried store does not load it from disk.
    await storeB.flush()
    expect(fsCalls.stats).toEqual([cacheA])
    expect(fsCalls.reads).toEqual([cacheA])
  })

  it('keeps the >8 MiB worker split path intact while reading small reports via fs/promises', async () => {
    const dir = makeTempDir()
    const largeCache = join(dir, 'large.json')
    writeFileSync(largeCache, ' '.repeat(8 * 1024 * 1024 + 32))

    const store = new TestUsageStore(largeCache, dir)
    await store.whenLoaded()

    expect(store.splitCalls).toEqual([largeCache])
    expect(fsCalls.reads).not.toContain(largeCache)
    expect(store.getScanState().enabled).toBe(true)
  })
})

describe('createUsageService lazy store loading', () => {
  it('loads only the queried provider when invoking usage methods', async () => {
    const dir = makeTempDir()
    const claudeState: ClaudeUsagePersistedState = {
      schemaVersion: 7,
      worktreeFingerprint: null,
      processedFiles: [],
      sessions: [],
      dailyAggregates: [],
      scanState: {
        enabled: true,
        lastScanStartedAt: 10,
        lastScanCompletedAt: 20,
        lastScanError: null
      }
    }
    writeFileSync(join(dir, 'orca-claude-usage.json'), serializeClaudeUsageReport(claudeState))
    writeFileSync(
      join(dir, 'orca-codex-usage.json'),
      JSON.stringify({
        schemaVersion: 7,
        worktreeFingerprint: null,
        processedFiles: [],
        sessions: [],
        dailyAggregates: [],
        scanState: {
          enabled: false,
          lastScanStartedAt: null,
          lastScanCompletedAt: null,
          lastScanError: null
        }
      })
    )
    writeFileSync(join(dir, 'orca-opencode-usage.json'), '{}')
    writeFileSync(join(dir, 'orca-muse-usage.json'), '{}')

    const service = createUsageService(createTestUsageStoreHost({ userDataPath: dir }))
    await service.ready

    expect(fsCalls.stats).toEqual([])
    expect(fsCalls.reads).toEqual([])

    const runUsage = await service.invoke(
      'codexUsage:getAutomationRunUsage',
      {
        worktreeId: 'wt-1',
        terminalSessionId: null,
        startedAt: 1000,
        completedAt: 2000
      },
      true
    )
    expect(runUsage).toMatchObject({
      status: 'unavailable',
      unavailableReason: 'usage_not_enabled'
    })
    expect(fsCalls.reads).toEqual([join(dir, 'orca-codex-usage.json')])

    const claudeScanState = await service.invoke('claudeUsage:getScanState', undefined, false)
    expect(claudeScanState).toMatchObject({ enabled: true, lastScanCompletedAt: 20 })
    expect(fsCalls.reads).toEqual([
      join(dir, 'orca-codex-usage.json'),
      join(dir, 'orca-claude-usage.json')
    ])

    await service.stop()
    expect(fsCalls.stats).not.toContain(join(dir, 'orca-opencode-usage.json'))
    expect(fsCalls.stats).not.toContain(join(dir, 'orca-muse-usage.json'))
  })
})
