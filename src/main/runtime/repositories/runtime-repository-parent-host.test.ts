import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { RepoUpdate } from '#shared/rpc-contract/projects/repo-params'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { RuntimeRepositorySettingsController } from './runtime-repository-settings-controller'

const parent = { owner: 'acme', repo: 'api' }
const host = 'ghe.acme.test'
let folder = ''

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-parent-host-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(folder, { recursive: true, force: true })
})

// The project's ID contains the parent's host. If it changes, the project loses its variables, secrets and bots.
it.each([
  { saved: { ...parent, host }, projectId: 'github:ghe.acme.test/acme/api' },
  { saved: parent, projectId: 'github:acme/api' },
  { saved: { ...parent, host: 'github.com' }, projectId: 'github:acme/api' }
])(
  'sending the Enterprise parent over $saved keeps $projectId and its variables',
  async ({ saved, projectId }) => {
    const dataFile = join(folder, 'data.json')
    const store = createSqliteTestStore(Store, { dataFile })
    for (const id of ['a', 'b']) {
      store.addRepo({
        id,
        path: join(folder, id),
        displayName: id,
        badgeColor: '#6b7280',
        addedAt: 1,
        kind: 'git',
        upstream: saved
      })
    }
    store.updateProject(projectId, { config: { envVars: { MINE: '1' } } })
    const controller = new RuntimeRepositorySettingsController({
      getStore: () => store,
      resolveRepo: async (selector) => store.getRepo(String(selector))!,
      findRegisteredRepo: (selector) => store.getRepo(selector)!,
      forgetTerminalTopology: () => {},
      invalidateResolvedWorktrees: () => {},
      invalidateWorktreeScan: () => {},
      notifyReposChanged: () => {},
      notifyWorktreesChanged: () => {}
    })

    for (const repo of ['a', 'b']) {
      const { updates } = RepoUpdate.parse({ repo, updates: { upstream: { ...parent, host } } })
      await controller.update(repo, { upstream: updates.upstream })
    }
    store.flush()
    await closeTestStores()

    const reloaded = createSqliteTestStore(Store, { dataFile })
    expect(reloaded.getProjectHostSetups().map((setup) => setup.projectId)).toEqual([
      projectId,
      projectId
    ])
    expect(
      reloaded.getProjects().find((project) => project.id === projectId)?.config?.envVars
    ).toEqual({ MINE: '1' })
  }
)
