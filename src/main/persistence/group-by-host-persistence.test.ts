import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'
import {
  getGroupByChoiceUpdate,
  resolveWorkspaceGroupBy
} from '../../shared/workspace-view/workspace-view-options'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

// What a build from before Group by Host reads: groupBy alone, unknown values dropped to the default.
const OLDER_READER_GROUP_BY: readonly unknown[] = ['none', 'workspace-status', 'repo', 'pr-status']
function readGroupByAsOlderBuild(groupBy: unknown): unknown {
  return OLDER_READER_GROUP_BY.includes(groupBy) ? groupBy : 'repo'
}

function profileWithUI(ui: Record<string, unknown>) {
  return {
    schemaVersion: 1,
    repos: [],
    worktreeMeta: {},
    settings: {},
    ui,
    githubCache: { pr: {}, issue: {} },
    workspaceSession: {}
  }
}

async function restart() {
  await closeTestStores()
  return createStore()
}

describe('Group by Host persistence', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-group-by-host-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('stores Host as a flag beside the previous groupBy, which an older build still reads', async () => {
    writeDataFile(profileWithUI({ groupBy: 'pr-status' }))
    const store = createStore()
    store.updateUI(getGroupByChoiceUpdate('host', store.getUI().groupBy))
    await store.flushAsync()

    const reopened = await restart()
    expect(resolveWorkspaceGroupBy(reopened.getUI())).toBe('host')
    const saved = readPersistedState().ui
    expect(saved.groupBy).toBe('pr-status')
    expect(saved.groupByHost).toBe(true)
    expect(readGroupByAsOlderBuild(saved.groupBy)).toBe('pr-status')

    reopened.updateUI(getGroupByChoiceUpdate('repo', reopened.getUI().groupBy))
    await reopened.flushAsync()
    const afterProject = await restart()
    expect(resolveWorkspaceGroupBy(afterProject.getUI())).toBe('repo')
    expect(readPersistedState().ui.groupBy).toBe('repo')
  })

  it('shows a grouping an older build saved after Host was picked', async () => {
    writeDataFile(profileWithUI({ groupBy: 'repo' }))
    const store = createStore()
    store.updateUI(getGroupByChoiceUpdate('host', store.getUI().groupBy))
    await store.flushAsync()
    await closeTestStores()

    // An older build keeps the unknown flag and saves only its own pick in groupBy.
    const saved = readPersistedState()
    writeDataFile({ ...saved, ui: { ...saved.ui, groupBy: 'workspace-status' } })
    expect(resolveWorkspaceGroupBy(createStore().getUI())).toBe('workspace-status')
  })

  it('leaves Host when an older client picks a grouping with groupBy alone', async () => {
    writeDataFile(profileWithUI({ groupBy: 'repo' }))
    const store = createStore()
    store.updateUI(getGroupByChoiceUpdate('host', store.getUI().groupBy))
    store.updateUI({ groupBy: 'none' })
    expect(resolveWorkspaceGroupBy(store.getUI())).toBe('none')
  })

  it('converts a saved 2-of-3 host filter to Group by Host once, keeping the filter and groupBy', async () => {
    writeDataFile(
      profileWithUI({ groupBy: 'none', visibleWorkspaceHostIds: ['local', 'ssh:devbox'] })
    )
    const store = createStore()
    expect(resolveWorkspaceGroupBy(store.getUI())).toBe('host')
    expect(store.getUI().groupBy).toBe('none')
    expect(store.getUI().visibleWorkspaceHostIds).toEqual(['local', 'ssh:devbox'])

    // The user leaves Host; the filter still selects two hosts, and the conversion must not return.
    store.updateUI(getGroupByChoiceUpdate('workspace-status', store.getUI().groupBy))
    await store.flushAsync()
    const reopened = await restart()
    expect(resolveWorkspaceGroupBy(reopened.getUI())).toBe('workspace-status')
    expect(reopened.getUI().visibleWorkspaceHostIds).toEqual(['local', 'ssh:devbox'])
  })

  it('converts an SSH host and a WSL distro, which are always two machines', async () => {
    writeDataFile(
      profileWithUI({
        groupBy: 'repo',
        visibleWorkspaceHostIds: ['ssh:buildbox', 'runtime:wsl:Ubuntu']
      })
    )
    expect(resolveWorkspaceGroupBy(createStore().getUI())).toBe('host')
  })

  it.each([
    ['no host filter', {}],
    ['all hosts', { visibleWorkspaceHostIds: null }],
    ['one host', { visibleWorkspaceHostIds: ['ssh:devbox'], workspaceHostScope: 'ssh:devbox' }],
    // One picker row: an SSH host and its managed server save both ids.
    [
      'one machine on two routes',
      { visibleWorkspaceHostIds: ['ssh:devbox', 'runtime:devbox-orcad'] }
    ]
  ])('leaves %s on its grouping', async (_label, filter) => {
    writeDataFile(profileWithUI({ groupBy: 'repo', ...filter }))
    const store = createStore()
    expect(resolveWorkspaceGroupBy(store.getUI())).toBe('repo')
    await store.flushAsync()
    const reopened = await restart()
    expect(resolveWorkspaceGroupBy(reopened.getUI())).toBe('repo')
  })
})
