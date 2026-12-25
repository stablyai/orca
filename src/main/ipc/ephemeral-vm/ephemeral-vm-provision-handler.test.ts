import '../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { listEphemeralVmRuntimes } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import * as vmMutations from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import * as secretBindings from '../../credentials/project-secrets/host-project-secret-binding-store'
import * as runtimeSsh from '../../ephemeral-vm/runtime-ssh'
import { ShellRecipeDriver } from '../../environment-providers/shell-recipe-driver'
import { Store } from '../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import { applyPluginConsent, revokePluginConsent } from '../../plugins/activation/plugin-enablement'
import { PluginService } from '../../plugins/plugin-service'
import { installTestPlugin } from '../../plugins/plugin-service.test-fixture'
import { mutateStoreTrustedOrcaHooks } from '../../runtime/client/mutate-trusted-orca-hooks'
import { handleEphemeralVmProvision } from './ephemeral-vm-provision-handler'
import { getRuntimeRecipeContext } from './ephemeral-vm-recipe-context'

const electronApp = vi.hoisted(() => ({ getPath: vi.fn() }))
vi.mock('electron', () => ({ app: electronApp, ipcMain: {} }))

async function openProfile(onTestFinished: (cleanup: () => Promise<void>) => void) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-vm-provision-'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await closeTestStores()
    await removeTempDirs([dir])
  })
  const profile = join(dir, 'profile')
  electronApp.getPath.mockReturnValue(profile)
  const store = createSqliteTestStore(Store, { dataFile: join(profile, 'data.json') })
  const repo = makeRepo({ id: 'repo', path: dir, executionHostId: 'local' })
  store.addRepo(repo)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no progress ID, so no event fields are used.
  const event = {} as IpcMainInvokeEvent
  const provision = (pluginService?: PluginService, projectId?: string) =>
    handleEphemeralVmProvision(
      event,
      { repoId: repo.id, recipeId: 'dev', projectId },
      store,
      pluginService
    )
  return { dir, profile, store, repo, provision }
}

it('passes only approved project build variables and saves the recipe policy used by later lifecycle steps', async ({
  onTestFinished
}) => {
  const { dir, profile, store, repo, provision } = await openProfile(onTestFinished)
  const approvedYaml = `environmentRecipes:
  - id: dev
    name: Dev
    create: printf provision
    destroy: none
    passEnv: ['APP_*']
`
  await mutateStoreTrustedOrcaHooks(store, {
    action: 'confirm',
    repoId: repo.id,
    kind: 'vmRecipe',
    contentHash: '565abf770bbe9f6639e825633c6f08f7b1aa66bb3ac565b2700f0d2bbab99714'
  })
  const create = vi
    .spyOn(ShellRecipeDriver.prototype, 'runCreate')
    .mockRejectedValue(new Error('Rejected by test launch boundary'))
  const yamlPath = join(dir, 'orca.yaml')
  await writeFile(yamlPath, approvedYaml.replace("    passEnv: ['APP_*']\n", ''))
  await expect(provision()).resolves.toMatchObject({
    ok: false,
    error: expect.stringContaining('Review and approve')
  })

  await writeFile(yamlPath, approvedYaml)
  const project = store.updateProject(store.getProjects()[0]!.id, {
    config: {
      envVars: { APP_ENV: 'fixture', BUILD_MODE: 'fixture' },
      secretDeclarations: [
        { name: 'APP_BUILD_TOKEN', stage: 'build' },
        { name: 'OTHER_BUILD_TOKEN', stage: 'build' }
      ]
    }
  })
  expect(project).not.toBeNull()
  const projectId = project!.id
  const bindings = new secretBindings.HostProjectSecretBindingStore(join(profile, 'bindings.json'))
  vi.spyOn(secretBindings, 'getHostProjectSecretBindingStore').mockReturnValue(bindings)
  vi.stubEnv('ORCA_TEST_BUILD_TOKEN', 'fixture-secret')
  for (const name of ['APP_BUILD_TOKEN', 'OTHER_BUILD_TOKEN']) {
    await bindings.setBinding({
      projectId,
      name,
      kind: 'host-env',
      envVarName: 'ORCA_TEST_BUILD_TOKEN'
    })
  }
  const target = { label: 'VM', host: 'vm.invalid', port: 22, username: 'test' }
  vi.spyOn(runtimeSsh, 'connectRuntimeOwnedSshTarget').mockResolvedValue({
    targetId: 'target-1',
    environmentId: 'environment-1',
    target: { ...target, id: 'target-1' }
  })
  create.mockImplementation(async ({ context, env }) => {
    expect(env).toEqual({ APP_ENV: 'fixture', APP_BUILD_TOKEN: 'fixture-secret' })
    return {
      ok: true,
      context: { ...context, recipeId: 'dev', repoPath: dir },
      result: { schemaVersion: 1, connection: { type: 'ssh', target, projectRoot: '/test' } },
      stdout: '',
      stderr: ''
    }
  })
  const reply = await provision(undefined, projectId)
  if (!reply.ok) {
    throw new Error(reply.error)
  }
  await writeFile(yamlPath, 'environmentRecipes: []')
  const { recipe } = await getRuntimeRecipeContext(store, profile, reply.runtime.id)
  expect(recipe.passEnv).toEqual(['APP_*'])
})

it.for(['revoked', 'replaced', 'revoked then reapproved'] as const)(
  'rejects a plugin recipe %s after the desktop write-ahead record is saved',
  async (change, { onTestFinished }) => {
    const { profile, provision, store } = await openProfile(onTestFinished)
    const installProvider = (version: string) =>
      installTestPlugin(
        profile,
        { id: 'providers', version, contributes: { vmRecipes: [{ path: 'recipe.json' }] } },
        {
          'recipe.json': JSON.stringify({
            schemaVersion: 1,
            id: 'dev',
            name: 'Dev',
            create: 'unused',
            destroy: 'none'
          })
        }
      )
    const plugin = await installProvider('1.0.0')
    store.updateSettings({ pluginConsents: { [plugin.pluginKey]: plugin.consentFingerprint } })
    const pluginService = new PluginService({
      userDataPath: profile,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => store.getSettings().pluginConsents ?? {},
      getDevPluginPaths: () => []
    })
    onTestFinished(() => pluginService.dispose())
    await pluginService.initialize()

    const mutate = vmMutations.mutateEphemeralVmRuntime
    vi.spyOn(vmMutations, 'mutateEphemeralVmRuntime').mockImplementation(async (path, mutation) => {
      const saved = await mutate(path, mutation)
      if (mutation.kind === 'begin') {
        if (change === 'replaced') {
          const replacement = await installProvider('2.0.0')
          store.updateSettings({
            pluginConsents: { [replacement.pluginKey]: replacement.consentFingerprint }
          })
          await pluginService.refresh()
        } else {
          revokePluginConsent({ store, pluginService, pluginKey: plugin.pluginKey })
          if (change === 'revoked then reapproved') {
            await applyPluginConsent({
              store,
              pluginService,
              pluginKey: plugin.pluginKey,
              decision: 'approve',
              reviewedFingerprint: plugin.consentFingerprint
            })
          }
        }
      }
      return saved
    })
    vi.spyOn(ShellRecipeDriver.prototype, 'runCreate').mockRejectedValue(
      new Error('Rejected by test launch boundary')
    )

    await expect(provision(pluginService)).resolves.toMatchObject({
      ok: false,
      error:
        'Plugin samples.providers no longer has the approved VM recipe dev. Review the plugin before retrying.'
    })
    expect(listEphemeralVmRuntimes(profile)).toEqual([])
  }
)
