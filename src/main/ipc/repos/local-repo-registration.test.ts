import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { hostWorktreeTargetForRepo } from '../../persistence/host-qualified-worktree-meta'
import { addLocalRepoFromPath } from './local-repo-registration'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

let root: string
let checkout: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-restore-folder-project-'))
  testState.dir = join(root, 'profile')
  checkout = join(root, 'project')
  mkdirSync(checkout)
  execFileSync('git', ['init', '--quiet'], { cwd: checkout })
})

afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

it('reopens the original primary workspace as a folder after the checkout moves into a child', async () => {
  const store = createStore()
  const original = await addLocalRepoFromPath(store, checkout)
  if ('error' in original) {
    throw new Error(original.error)
  }
  const workspace = hostWorktreeTargetForRepo(
    `${original.repo.id}::${original.repo.path}`,
    original.repo
  )
  store.setWorktreeMeta(workspace, { comment: 'Keep the primary workspace metadata' })
  const child = join(checkout, 'tool')
  mkdirSync(child)
  const gitMarker = join(checkout, '.git')
  renameSync(gitMarker, join(child, '.git'))
  writeFileSync(gitMarker, 'gitdir: ../missing-checkout\n')
  expect(await addLocalRepoFromPath(store, checkout, 'folder')).toMatchObject({
    repo: { id: original.repo.id, kind: 'git' }
  })
  rmSync(gitMarker)

  const reopened = await addLocalRepoFromPath(store, checkout, 'folder')
  expect(reopened).toMatchObject({
    alreadyExisted: true,
    repo: { id: original.repo.id, path: original.repo.path, kind: 'folder' }
  })
  expect(store.getRepos()).toHaveLength(1)
  expect(store.getWorktreeMetaForHost(workspace.id, LOCAL_EXECUTION_HOST_ID)?.comment).toBe(
    'Keep the primary workspace metadata'
  )
  expect(
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: child }).toString().trim()
  ).toBe('true')
})
