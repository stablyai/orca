import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { resolveWorkspaceGroupBy } from '../../shared/workspace-view/workspace-view-options'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { Store } from './loading-store/store'
import { DelayedAuthority } from './loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { ProfileStateSqliteAuthority } from './profile-state/profile-state-sqlite-authority'
import { makeRepo, readPersistedState, testState } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const FIXED_NOW = Date.UTC(2026, 11, 4, 12, 0, 0)

// Guards #53012: setting _groupByHostFromHostFilterMigrated at load called markNeedsSave(), forcing
// a full-profile save that serialized every worktreeMeta entry on main instead of saving ui alone.
function buildWorktreeMeta(count: number): Record<string, WorktreeMeta> {
  const entries: Record<string, WorktreeMeta> = {}
  for (let i = 0; i < count; i += 1) {
    entries[`r1::/w/${i}`] = {
      displayName: `wt-${i}`,
      comment: `note-${i}`,
      isArchived: false,
      isPinned: false,
      isUnread: false,
      sortOrder: i,
      lastActivityAt: FIXED_NOW - i,
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null
    }
  }
  return entries
}

async function seedPreUpgradeProfile(
  dir: string,
  worktreeCount: number,
  uiOverrides: Record<string, unknown>
): Promise<string> {
  const dbPath = join(dir, 'profile-state.db')
  const dataFile = join(dir, 'orca-data.json')

  const seedStore = new Store({
    dataFile,
    profileStateAuthority: new ProfileStateSqliteAuthority(dbPath, 'perf-test')
  })
  seedStore.addRepo(makeRepo({ id: 'r1' }))
  await seedStore.flushAsync()
  await seedStore.freezeWritesAsync()

  // Reload once so every pre-existing load migration marker is persisted before removing ours.
  const normalizeAuthority = new ProfileStateSqliteAuthority(dbPath, 'perf-test')
  const normalizeStore = new Store({ dataFile, profileStateAuthority: normalizeAuthority })
  await normalizeStore.flushAsync()
  const baseline = JSON.parse(normalizeAuthority.readSerializedState() ?? '{}')
  await normalizeStore.freezeWritesAsync()

  const ui = { ...baseline.ui, ...uiOverrides }
  delete ui._groupByHostFromHostFilterMigrated
  delete ui.groupByHost

  const rewrite = new ProfileStateSqliteAuthority(dbPath, 'perf-test')
  try {
    rewrite.writeSerializedState(
      Buffer.from(
        JSON.stringify({
          ...baseline,
          worktreeMeta: buildWorktreeMeta(worktreeCount),
          ui
        })
      )
    )
  } finally {
    rewrite.close()
  }
  return dbPath
}

describe('Group by Host load migration save scope', () => {
  const dirs: string[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  async function verifyMigrationSaveScope(args: {
    worktreeCount: number
    uiOverrides: Record<string, unknown>
    expectedGroupBy: 'host' | 'repo'
    expectedSavedGroupBy: 'none' | 'repo'
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-group-by-host-perf-'))
    dirs.push(dir)
    testState.dir = dir
    installFakeAppEnvironment({ getPath: () => dir })

    const dbPath = await seedPreUpgradeProfile(dir, args.worktreeCount, args.uiOverrides)
    const dataFile = join(dir, 'orca-data.json')

    const firstAuthority = new DelayedAuthority(
      new ProfileStateSqliteAuthority(dbPath, 'perf-test')
    )
    const firstStore = new Store({ dataFile, profileStateAuthority: firstAuthority })
    expect(resolveWorkspaceGroupBy(firstStore.getUI())).toBe(args.expectedGroupBy)
    expect(firstStore.getUI().groupBy).toBe(args.expectedSavedGroupBy)
    await vi.advanceTimersByTimeAsync(2_000)
    await firstStore.freezeWritesAsync()

    expect(firstAuthority.captures.map((batch) => batch.map((item) => item.domain))).toEqual([
      ['ui']
    ])
    expect(firstAuthority.patchCaptures.flat()).toEqual([])
    expect(Object.keys(readPersistedState(dataFile, 'perf-test').worktreeMeta)).toHaveLength(
      args.worktreeCount
    )

    // Next load already has the migration marker and schedules no migration save at all.
    const secondAuthority = new DelayedAuthority(
      new ProfileStateSqliteAuthority(dbPath, 'perf-test')
    )
    const secondStore = new Store({ dataFile, profileStateAuthority: secondAuthority })
    expect(resolveWorkspaceGroupBy(secondStore.getUI())).toBe(args.expectedGroupBy)
    await vi.advanceTimersByTimeAsync(5_000)
    await secondStore.freezeWritesAsync()

    expect(secondAuthority.captures).toEqual([])
    expect(secondAuthority.patchCaptures).toEqual([])
  }

  it('converts a 2-machine host filter with a ui-only save at 750 and 7,500 worktrees', async () => {
    for (const worktreeCount of [750, 7_500]) {
      await verifyMigrationSaveScope({
        worktreeCount,
        uiOverrides: { groupBy: 'none', visibleWorkspaceHostIds: ['local', 'ssh:devbox'] },
        expectedGroupBy: 'host',
        expectedSavedGroupBy: 'none'
      })
    }
  })

  it('marks non-converting profiles migrated with a ui-only save at 750 and 7,500 worktrees', async () => {
    for (const worktreeCount of [750, 7_500]) {
      await verifyMigrationSaveScope({
        worktreeCount,
        uiOverrides: { groupBy: 'repo', visibleWorkspaceHostIds: null },
        expectedGroupBy: 'repo',
        expectedSavedGroupBy: 'repo'
      })
    }
  })
})
