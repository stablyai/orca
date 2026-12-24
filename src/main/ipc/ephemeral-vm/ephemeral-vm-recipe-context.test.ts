import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { upsertEphemeralVmRuntime } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { getRuntimeRecipeContext } from './ephemeral-vm-recipe-context'

it('keeps legacy VM commands on the base environment when project YAML changes', async ({
  onTestFinished
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-vm-recipe-'))
  onTestFinished(async () => {
    await closeTestStores()
    await removeTempDirs([dir])
  })
  const profile = join(dir, 'profile')
  const store = createSqliteTestStore(Store, { dataFile: join(profile, 'data.json') })
  const repo = makeRepo({ id: 'project', path: dir, executionHostId: 'local' })
  store.addRepo(repo)
  upsertEphemeralVmRuntime(profile, {
    id: 'vm',
    repoId: repo.id,
    repoPath: repo.path,
    recipeId: 'dev',
    recipe: { id: 'dev', name: 'Dev', create: './create', destroy: './original-destroy' },
    status: 'running',
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1,
    recipeResult: { schemaVersion: 1, pairingCode: 'test', projectRoot: '/workspace' }
  })
  store.removeProjectForHost(repo)
  await writeFile(
    join(dir, 'orca.yaml'),
    `environmentRecipes:
  - id: dev
    name: Dev
    create: ./create
    destroy: ./new-destroy
    timeoutSeconds:
      destroy: 60
    passEnv: ['SECRET_*']
`
  )

  const { recipe } = await getRuntimeRecipeContext(store, profile, 'vm')
  expect(recipe).toMatchObject({
    destroy: './original-destroy',
    passEnv: []
  })
  expect(recipe.timeoutSeconds).toBeUndefined()
})
