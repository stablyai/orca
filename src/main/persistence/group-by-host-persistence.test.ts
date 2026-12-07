import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import {
  getGroupByChoiceUpdate,
  resolveWorkspaceGroupBy
} from '../../shared/workspace-view/workspace-view-options'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

function writeProfileWithUI(ui: Record<string, unknown>) {
  const base = getDefaultPersistedState(testState.dir)
  writeDataFile({ ...base, ui: { ...base.ui, ...ui } })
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

  it('stores Host as a flag beside previous groupBy and clears it on any other choice', async () => {
    writeProfileWithUI({ groupBy: 'pr-status' })
    const store = createStore()
    store.updateUI(getGroupByChoiceUpdate('host'))
    await store.flushAsync()

    const reopened = await restart()
    expect(resolveWorkspaceGroupBy(reopened.getUI())).toBe('host')
    expect(readPersistedState().ui).toMatchObject({ groupBy: 'pr-status', groupByHost: true })

    // An older client sending groupBy alone also leaves Host.
    reopened.updateUI({ groupBy: 'none' })
    expect(resolveWorkspaceGroupBy(reopened.getUI())).toBe('none')

    reopened.updateUI(getGroupByChoiceUpdate('host'))
    reopened.updateUI(getGroupByChoiceUpdate('repo'))
    await reopened.flushAsync()
    const afterProject = await restart()
    expect(resolveWorkspaceGroupBy(afterProject.getUI())).toBe('repo')
    expect(readPersistedState().ui.groupBy).toBe('repo')
  })

  it('converts a 2-machine host filter once, keeping filter and groupBy across restarts', async () => {
    writeProfileWithUI({ groupBy: 'none', visibleWorkspaceHostIds: ['local', 'ssh:devbox'] })
    const store = createStore()
    expect(resolveWorkspaceGroupBy(store.getUI())).toBe('host')
    expect(store.getUI()).toMatchObject({
      groupBy: 'none',
      visibleWorkspaceHostIds: ['local', 'ssh:devbox']
    })

    store.updateUI(getGroupByChoiceUpdate('workspace-status'))
    await store.flushAsync()
    const reopened = await restart()
    expect(resolveWorkspaceGroupBy(reopened.getUI())).toBe('workspace-status')
    expect(reopened.getUI().visibleWorkspaceHostIds).toEqual(['local', 'ssh:devbox'])
  })

  it('converts an SSH host plus WSL distro as two machines', () => {
    writeProfileWithUI({
      groupBy: 'repo',
      visibleWorkspaceHostIds: ['ssh:buildbox', 'runtime:wsl:Ubuntu']
    })
    expect(resolveWorkspaceGroupBy(createStore().getUI())).toBe('host')
  })

  it.each([
    ['all hosts', { visibleWorkspaceHostIds: null }],
    ['one host', { visibleWorkspaceHostIds: ['ssh:devbox'], workspaceHostScope: 'ssh:devbox' }],
    [
      'one machine on two routes',
      { visibleWorkspaceHostIds: ['ssh:devbox', 'runtime:devbox-orcad'] }
    ]
  ])('leaves %s on its grouping', (_label, filter) => {
    writeProfileWithUI({ groupBy: 'repo', ...filter })
    expect(resolveWorkspaceGroupBy(createStore().getUI())).toBe('repo')
  })
})
