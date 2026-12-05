import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { Store } from '../../persistence/loading-store/store'
import { makeTerminalTab } from '../../persistence/persistence-session-fixtures'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo,
  readPersistedStateJson
} from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'

let sandbox: string

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

it('moves all folder workspace identities and their tabs together or none of them', async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'orca-project-move-'))
  const dataFile = join(sandbox, 'profile', 'data.json')
  const oldPath = join(sandbox, 'old')
  const newPath = join(sandbox, 'new')
  const blockedPath = join(sandbox, 'blocked')
  await mkdir(oldPath)
  await mkdir(blockedPath)
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  const repo = makeRepo({ id: 'folder', kind: 'folder', path: oldPath })
  store.addRepo(repo)
  const oldRoot = `folder::${oldPath}`
  const newRoot = `folder::${newPath}`
  const suffix = '::workspace:12345678-1234-4234-8234-123456789abc'
  const target = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
  store.setWorktreeMeta(target(oldRoot), { displayName: 'Root' })
  store.setWorktreeMeta(target(oldRoot + suffix), { displayName: 'Extra' })
  store.setWorktreeMeta(target(`folder::${blockedPath}${suffix}`), { comment: 'Keep me' })
  const tab = (worktreeId: string, id: string) => makeTerminalTab({ id, worktreeId, ptyId: null })
  store.patchWorkspaceSession({
    tabsByWorktree: {
      [oldRoot]: [tab(oldRoot, 'root-tab')],
      [oldRoot + suffix]: [tab(oldRoot + suffix, 'extra-tab')]
    }
  })
  await rename(oldPath, newPath)
  const locate = (path: string) =>
    runtime.updateProjectHostSetup({ setupId: 'folder', updates: { path } })
  await store.flushPendingOrThrowAsync()
  const before = readPersistedStateJson(dataFile)
  await expect(locate(blockedPath)).rejects.toThrow(/overwriting saved state/)
  expect(store.getWorktreeMeta(oldRoot)?.displayName).toBe('Root')
  await store.flushPendingOrThrowAsync()
  expect(readPersistedStateJson(dataFile)).toBe(before)

  expect(await locate(newPath)).toMatchObject({
    repo: { id: 'folder', path: newPath },
    setup: { id: 'folder', path: newPath }
  })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  const restored = createSqliteTestStore(Store, { dataFile })
  expect(restored.getRepos()).toMatchObject([{ id: 'folder', path: newPath }])
  expect(restored.getProjectHostSetups()).toMatchObject([{ id: 'folder', path: newPath }])
  expect(restored.getWorktreeMetaForHost(newRoot, 'local')).toMatchObject({
    displayName: 'Root',
    priorWorktreeIds: [oldRoot]
  })
  expect(restored.getWorktreeMetaForHost(newRoot + suffix, 'local')).toMatchObject({
    displayName: 'Extra',
    priorWorktreeIds: [oldRoot + suffix]
  })
  expect(restored.getWorktreeMetaForHost(oldRoot, 'local')).toBeUndefined()
  expect(restored.getWorktreeMetaForHost(oldRoot + suffix, 'local')).toBeUndefined()
  expect(restored.getWorkspaceSession().tabsByWorktree).toEqual({
    [newRoot]: [expect.objectContaining({ id: 'root-tab', worktreeId: newRoot })],
    [newRoot + suffix]: [expect.objectContaining({ id: 'extra-tab', worktreeId: newRoot + suffix })]
  })
})
