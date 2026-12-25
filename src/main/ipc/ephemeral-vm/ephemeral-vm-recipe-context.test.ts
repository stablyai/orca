import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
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
import { hashOrcaHookContent } from '../../../shared/hashing/orca-hook-content-hash'
import { getVmRecipeTrustContent } from '../../../shared/workspace-setup/hooks/vm-recipe-trust-content'
import { withOrcaHookScriptConfirmed } from '../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { listEphemeralVmRuntimesAsync } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { loadHooksAsync } from '../../workspace-hooks/hooks'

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
  const file = join(dir, 'orca.yaml')
  await writeFile(
    file,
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

  await writeFile(
    file,
    `environmentRecipes:
  - id: dev
    name: Dev
    create: ./create
    destroy: ./original-destroy
    timeoutSeconds:
      destroy: 60
    passEnv: ['VM_API_TOKEN']
`
  )
  expect((await getRuntimeRecipeContext(store, profile, 'vm')).recipe).toMatchObject({
    passEnv: [],
    timeoutSeconds: { destroy: 60 }
  })

  const content = getVmRecipeTrustContent(await loadHooksAsync(repo.path))
  store.updateUI({
    trustedOrcaHooks: withOrcaHookScriptConfirmed(
      {},
      repo.id,
      'vmRecipe',
      hashOrcaHookContent(content)
    )
  })
  expect((await getRuntimeRecipeContext(store, profile, 'vm')).recipe).toMatchObject({
    passEnv: ['VM_API_TOKEN'],
    timeoutSeconds: { destroy: 60 }
  })
  expect((await listEphemeralVmRuntimesAsync(profile))[0]?.recipeExecutionOptions).toEqual({
    passEnv: ['VM_API_TOKEN'],
    timeoutSeconds: { destroy: 60 }
  })
})
