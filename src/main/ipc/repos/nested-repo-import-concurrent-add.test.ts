import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const detection = vi.hoisted(() => ({ during: async (): Promise<unknown> => undefined }))
vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../repository-icons/repo-icon-autodetect', () => ({
  detectRepoLocalMetadata: async () => {
    const { during } = detection
    detection.during = async () => undefined
    await during()
    return {}
  }
}))

import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { addLocalRepoFromPath } from './local-repo-registration'
import { registerNestedRepoImportHandler } from './nested-repo-import-handler'

let sandbox: string
let parent: string
beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-nested-import-')))
  parent = join(sandbox, 'repos')
  await mkdir(parent)
})
afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

it.each([
  { mode: 'separate', kind: 'git', folder: 'api' },
  { mode: 'project', kind: 'folder', folder: '' }
] as const)(
  'saves one project when the same folder is added during a $mode import',
  async ({ mode, kind, folder }) => {
    const api = join(parent, 'api')
    await mkdir(api)
    execFileSync('git', ['init', '--quiet', api])
    const store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    registerNestedRepoImportHandler(null, store, () => {}, {
      handle: (channel, listener) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler ignores its event.
        handlers.set(channel, (...args) => listener({} as never, ...args))
      }
    })
    detection.during = () => addLocalRepoFromPath(store, join(parent, folder), kind)

    const result = await handlers.get('projectGroups:importNested')?.({
      parentPath: parent,
      groupName: '',
      projectPaths: [api],
      mode
    })

    expect(store.getRepos()).toHaveLength(1)
    expect(result).toMatchObject({
      importedCount: 0,
      alreadyKnownCount: 1,
      projects: [{ projectId: store.getRepos()[0].id }]
    })
  }
)
