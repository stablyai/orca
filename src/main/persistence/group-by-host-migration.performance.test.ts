import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { resolveWorkspaceGroupBy } from '../../shared/workspace-view/workspace-view-options'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { Store } from './loading-store/store'
import { DelayedAuthority } from './loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { ProfileStateSqliteAuthority } from './profile-state/profile-state-sqlite-authority'
import { makeRepo, testState } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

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
      lastActivityAt: i,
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
  const seedAuthority = new ProfileStateSqliteAuthority(dbPath, 'perf-test')
  const seedStore = new Store({ dataFile, profileStateAuthority: seedAuthority })
  seedStore.addRepo(makeRepo({ id: 'r1' }))
  await seedStore.flushAsync()
  const baseline = JSON.parse(seedAuthority.readSerializedState() ?? '{}')
  await seedStore.freezeWritesAsync()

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

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([750, 7500])(
    'saves only ui and serializes zero worktreeMeta entries on first load at %i worktrees',
    async (count) => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-group-by-host-perf-'))
      dirs.push(dir)
      testState.dir = dir
      installFakeAppEnvironment({ getPath: () => dir })

      const dbPath = await seedPreUpgradeProfile(dir, count, {
        groupBy: 'none',
        visibleWorkspaceHostIds: ['local', 'ssh:devbox']
      })
      const dataFile = join(dir, 'orca-data.json')

      const firstAuthority = new DelayedAuthority(
        new ProfileStateSqliteAuthority(dbPath, 'perf-test')
      )
      const firstStore = new Store({ dataFile, profileStateAuthority: firstAuthority })
      expect(resolveWorkspaceGroupBy(firstStore.getUI())).toBe('host')
      expect(firstStore.getUI().groupBy).toBe('none')
      await firstStore.flushPendingOrThrowAsync({
        drainToStableGeneration: false,
        trackedOnly: true
      })
      await firstStore.freezeWritesAsync()

      expect(firstAuthority.captures.map((batch) => batch.map((item) => item.domain))).toEqual([
        ['ui']
      ])
      expect(firstAuthority.patchCaptures.flat()).toEqual([])

      // Next load already has the migration marker and schedules no migration save at all.
      const secondAuthority = new DelayedAuthority(
        new ProfileStateSqliteAuthority(dbPath, 'perf-test')
      )
      const secondStore = new Store({ dataFile, profileStateAuthority: secondAuthority })
      expect(resolveWorkspaceGroupBy(secondStore.getUI())).toBe('host')
      await secondStore.flushPendingOrThrowAsync({
        drainToStableGeneration: false,
        trackedOnly: true
      })
      await secondStore.freezeWritesAsync()

      expect(secondAuthority.captures).toEqual([])
      expect(secondAuthority.patchCaptures).toEqual([])
    }
  )

  it('saves only ui when no host-filter conversion is needed and skips saving on the next load', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-group-by-host-perf-'))
    dirs.push(dir)
    testState.dir = dir
    installFakeAppEnvironment({ getPath: () => dir })

    const dbPath = await seedPreUpgradeProfile(dir, 750, {
      groupBy: 'repo',
      visibleWorkspaceHostIds: null
    })
    const dataFile = join(dir, 'orca-data.json')

    const firstAuthority = new DelayedAuthority(
      new ProfileStateSqliteAuthority(dbPath, 'perf-test')
    )
    const firstStore = new Store({ dataFile, profileStateAuthority: firstAuthority })
    expect(resolveWorkspaceGroupBy(firstStore.getUI())).toBe('repo')
    await firstStore.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    await firstStore.freezeWritesAsync()

    expect(firstAuthority.captures.map((batch) => batch.map((item) => item.domain))).toEqual([
      ['ui']
    ])
    expect(firstAuthority.patchCaptures.flat()).toEqual([])

    const secondAuthority = new DelayedAuthority(
      new ProfileStateSqliteAuthority(dbPath, 'perf-test')
    )
    const secondStore = new Store({ dataFile, profileStateAuthority: secondAuthority })
    expect(resolveWorkspaceGroupBy(secondStore.getUI())).toBe('repo')
    await secondStore.flushPendingOrThrowAsync({
      drainToStableGeneration: false,
      trackedOnly: true
    })
    await secondStore.freezeWritesAsync()

    expect(secondAuthority.captures).toEqual([])
    expect(secondAuthority.patchCaptures).toEqual([])
  })
})
