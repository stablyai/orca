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
      comment: '',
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

async function seedPreUpgradeProfile(dir: string, worktreeCount: number): Promise<string> {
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

  const ui = { ...baseline.ui, groupBy: 'none', visibleWorkspaceHostIds: ['local', 'ssh:devbox'] }
  delete ui._groupByHostFromHostFilterMigrated
  delete ui.groupByHost

  const rewrite = new ProfileStateSqliteAuthority(dbPath, 'perf-test')
  try {
    rewrite.writeSerializedState(
      Buffer.from(
        JSON.stringify({ ...baseline, worktreeMeta: buildWorktreeMeta(worktreeCount), ui })
      )
    )
  } finally {
    rewrite.close()
  }
  return dbPath
}

async function loadAndCapture(dbPath: string, dataFile: string, advanceMs: number) {
  const authority = new DelayedAuthority(new ProfileStateSqliteAuthority(dbPath, 'perf-test'))
  const store = new Store({ dataFile, profileStateAuthority: authority })
  const ui = store.getUI()
  await vi.advanceTimersByTimeAsync(advanceMs)
  await store.freezeWritesAsync()
  return { ui, authority }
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

  it('migrates at load with a ui-only save and no follow-up save at 750 and 7,500 worktrees', async () => {
    for (const worktreeCount of [750, 7_500]) {
      const dir = mkdtempSync(join(tmpdir(), 'orca-group-by-host-perf-'))
      dirs.push(dir)
      testState.dir = dir
      installFakeAppEnvironment({ getPath: () => dir })

      const dbPath = await seedPreUpgradeProfile(dir, worktreeCount)
      const dataFile = join(dir, 'orca-data.json')

      const first = await loadAndCapture(dbPath, dataFile, 2_000)
      expect(resolveWorkspaceGroupBy(first.ui)).toBe('host')
      expect(first.ui.groupBy).toBe('none')
      expect(first.authority.captures.map((b) => b.map((i) => i.domain))).toEqual([['ui']])
      expect(first.authority.patchCaptures.flat()).toEqual([])
      expect(Object.keys(readPersistedState(dataFile, 'perf-test').worktreeMeta)).toHaveLength(
        worktreeCount
      )

      const second = await loadAndCapture(dbPath, dataFile, 5_000)
      expect(resolveWorkspaceGroupBy(second.ui)).toBe('host')
      expect(second.authority.captures).toEqual([])
      expect(second.authority.patchCaptures).toEqual([])
    }
  })
})
