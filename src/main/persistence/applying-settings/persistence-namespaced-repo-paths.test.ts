// A Git project saved as `\\?\UNC\wsl.localhost\…` before ingress canonicalisation loads in the plain
// UNC spelling its watcher and setup runner read. Folder projects, upgraded or not, keep their path: their workspace id holds it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  withPlatform,
  writeDataFile
} from '../persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-namespaced-repos-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('loads a namespaced Git project in its plain UNC spelling, leaving folder projects as saved', async () => {
  const folderPath = '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me\\notes'
  const upgradedPath = '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me\\site'
  writeDataFile({
    ...getDefaultPersistedState(testState.dir),
    repos: [
      makeRepo({ id: 'git', path: '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\me\\app' }),
      makeRepo({ id: 'drive', path: '\\\\.\\C:\\code\\api' }),
      makeRepo({ id: 'folder', kind: 'folder', path: folderPath }),
      makeRepo({ id: 'upgraded', path: upgradedPath, folderUpgradeGitRootPath: upgradedPath })
    ]
  })

  const store = await withPlatform('win32', async () => createStore())

  expect(store.getRepos().map((repo) => [repo.id, repo.path])).toEqual([
    ['git', '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'],
    ['drive', 'C:\\code\\api'],
    ['folder', folderPath],
    ['upgraded', upgradedPath]
  ])
})
