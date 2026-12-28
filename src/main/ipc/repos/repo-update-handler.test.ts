import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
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
  kind: 'folder',
  executionHostId,
  ...(executionHostId === 'ssh:box' ? { connectionId: 'box' } : {}),
  hookSettings: {
    mode: 'override',
    setupRunPolicy: 'ask',
    scripts: { setup: `${executionHostId} setup`, archive: `${executionHostId} archive` }
  }
})

let folder: string
let store: Store

async function saveStartupPolicy(hostId: string): Promise<void> {
  let update: IpcHandleListener | undefined
  registerRepoUpdateHandler(null, store, {
    handle: (_channel, listener) => {
      update = listener
    }
  })
  // @ts-expect-error -- the handler never reads its event
  await update?.(null, {
    repoId: 'shared-id',
    hostId,
    updates: { setupAgentStartupPolicy: 'wait-for-setup' }
  })
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'orca-repo-update-'))
  store = createSqliteTestStore(Store, { dataFile: join(folder, 'data.json') })
})
afterEach(async () => {
  await closeTestStores()
  await rm(folder, { recursive: true, force: true })
})

it.each(['local', 'ssh:box'] as const)(
  'changes only the startup policy of the named row and keeps its scripts (%s)',
  async (hostId) => {
    store.addRepo(row('local'))
    store.addRepo(row('ssh:box'))

    await saveStartupPolicy(hostId)

    const settings = Object.fromEntries(
      store.getRepos().map((repo) => [repo.executionHostId, repo.hookSettings])
    )
    expect(settings).toEqual({
      local: {
        mode: 'override',
        setupRunPolicy: 'ask',
        setupAgentStartupPolicy: hostId === 'local' ? 'wait-for-setup' : 'start-immediately',
        scripts: { setup: 'local setup', archive: 'local archive' }
      },
      'ssh:box': {
        mode: 'override',
        setupRunPolicy: 'ask',
        setupAgentStartupPolicy: hostId === 'ssh:box' ? 'wait-for-setup' : 'start-immediately',
        scripts: { setup: 'ssh:box setup', archive: 'ssh:box archive' }
      }
    })
  }
)

it('keeps the scripts of a row whose saved host is malformed, which counts as local', async () => {
  // An incomplete host, as an old profile can hold it.
  store.addRepo({ ...row('local'), executionHostId: 'ssh:' })

  await saveStartupPolicy('local')

  expect(store.getRepos()[0]?.hookSettings).toEqual({
    mode: 'override',
    setupRunPolicy: 'ask',
    setupAgentStartupPolicy: 'wait-for-setup',
    scripts: { setup: 'local setup', archive: 'local archive' }
  })
})
