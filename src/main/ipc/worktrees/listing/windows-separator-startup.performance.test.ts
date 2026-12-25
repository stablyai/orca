import { expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { rekeyWindowsSeparatorWorktreesAtStartup } from '../../../workspaces/catalog/windows-separator-startup'

// STA-34835 / #81112: canonical ids paid a full session scan for every repo before hydration.
it.each([10, 100])('scans each session map once per phase for %i repos', async (count) => {
  testState.dir = mkdtempSync(join(tmpdir(), 'separator-scale-'))
  try {
    const store = createStore()
    const repos = Array.from({ length: count }, (_, i) =>
      makeRepo({
        id: `repo${i}`,
        path: i % 2 ? `C:/repo${i}` : `\\\\wsl.localhost\\Ubuntu\\repo${i}`
      })
    )
    const ids = repos.map((repo) => `${repo.id}::${repo.path}`)
    let scans = 0
    const record = () =>
      new Proxy<Record<string, never[]>>(Object.fromEntries(ids.map((id) => [id, []])), {
        ownKeys(target) {
          scans++
          return Reflect.ownKeys(target)
        }
      })
    const session = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: record(),
      unifiedTabs: record(),
      tabGroups: record(),
      browserTabsByWorktree: record(),
      openFilesByWorktree: record()
    }
    vi.spyOn(store, 'getRepos').mockReturnValue(repos)
    vi.spyOn(store, 'getWorkspaceSession').mockReturnValue(session)
    await rekeyWindowsSeparatorWorktreesAtStartup(store, async () => [])
    expect(scans).toBe(10)
  } finally {
    vi.restoreAllMocks()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  }
})
