import { afterEach, beforeEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import type { Store } from '../../../persistence/loading-store/store'
import { terminalTab } from '../../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { rekeyStoredWindowsSeparatorWorktreeIds } from '../../../workspaces/catalog/windows-separator-worktree-meta'
import { buildDetectedGitWorktrees } from './ssh-worktree-fallback'

// An old WSL bridge keyed the main checkout `C:\…`; listings now say `C:/…` (#57602 upgrade QA).
const backslashId = 'repo-1::C:\\Users\\dev\\gitproj'
const forwardId = 'repo-1::C:/Users/dev/gitproj'
const local = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
const tabs = (id: string, count: number) =>
  Array.from({ length: count }, (_, i) => terminalTab(`tab-${i}`, id, null, null))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-separator-startup-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function upgradedStore(repoFields: Record<string, unknown> = {}): Promise<Store> {
  const written = createStore()
  written.addRepo(makeRepo({ id: 'repo-1', path: 'C:\\Users\\dev\\gitproj', ...repoFields }))
  written.setWorktreeMeta(local(backslashId), { displayName: 'renamed-main', lastActivityAt: 100 })
  written.setWorkspaceSession({
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [backslashId]: tabs(backslashId, 4) }
  })
  await written.flushPendingOrThrowAsync()
  await closeTestStores()
  return createStore()
}

it('re-keys stored backslash ids with their tabs before the renderer hydrates', async () => {
  const store = await upgradedStore()

  // Startup runs first; the renderer then hydrates what the store holds under the C:/ id.
  rekeyStoredWindowsSeparatorWorktreeIds(store)
  expect(store.getWorkspaceSession().tabsByWorktree?.[forwardId]).toHaveLength(4)
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toBeUndefined()

  // The first listing finds everything already under the listed id.
  const repo = store.getRepo('repo-1')!
  const main = buildDetectedGitWorktrees(store, repo, [
    {
      path: 'C:/Users/dev/gitproj',
      head: 'a',
      branch: 'refs/heads/main',
      isBare: false,
      isMainWorktree: true
    }
  ]).find((row) => row.id === forwardId)
  expect(main?.displayName).toBe('renamed-main')
})

it('leaves an upgraded folder main checkout under repo.path, as its listing keys it', async () => {
  const store = await upgradedStore({ folderUpgradeGitRootPath: 'C:/Users/dev/gitproj' })

  rekeyStoredWindowsSeparatorWorktreeIds(store)
  expect(store.getWorkspaceSession().tabsByWorktree?.[backslashId]).toHaveLength(4)
  expect(store.getWorktreeMeta(backslashId)?.displayName).toBe('renamed-main')
})
