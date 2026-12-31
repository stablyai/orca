import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import type { IpcHandleListener } from '../lazy-ipc-group'
import { registerRepoUpdateHandler } from './repo-update-handler'

const row = (executionHostId: 'local' | 'ssh:box'): Repo => ({
  id: 'shared-id',
  path: '/app',
  displayName: 'app',
  badgeColor: '#6b7280',
  addedAt: 1,
  kind: 'git',
  executionHostId,
  ...(executionHostId === 'ssh:box' ? { connectionId: 'box' } : {}),
  hookSettings: { mode: 'auto', scripts: { setup: 'old setup', archive: 'old archive' } }
})

it('keeps scripts another window saved when only the Wait choice is saved', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-repo-update-'))
  const store = createSqliteTestStore(Store, { dataFile: join(folder, 'data.json') })
  onTestFinished(async () => {
    await closeTestStores()
    await rm(folder, { recursive: true, force: true })
  })
  let update: IpcHandleListener | undefined
  registerRepoUpdateHandler(null, store, { handle: (_channel, listener) => (update = listener) })
  const save = (updates: object) =>
    // @ts-expect-error -- the handler never reads its event
    update?.(null, { repoId: 'shared-id', hostId: 'ssh:box', updates })
  store.addRepo(row('local'))
  store.addRepo(row('ssh:box'))

  const scripts = { setup: 'new setup', archive: 'new archive' }
  await save({ hookSettings: { mode: 'auto', setupRunPolicy: 'ask', scripts } })
  await save({ setupAgentStartupPolicy: 'wait-for-setup' })
  await save({ archiveScript: 'later archive' })

  expect(store.getRepos().map((repo) => repo.hookSettings)).toMatchObject([
    { scripts: { setup: 'old setup', archive: 'old archive' } },
    {
      setupRunPolicy: 'ask',
      setupAgentStartupPolicy: 'wait-for-setup',
      scripts: { setup: 'new setup', archive: 'later archive' }
    }
  ])
})
