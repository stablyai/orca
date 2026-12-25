import '../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { PersistedTrustedOrcaHooks } from '../../shared/workspace-setup/orca-yaml-hook-types'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { Store } from '../persistence/loading-store/store'
import { mutateStoreTrustedOrcaHooks } from '../runtime/client/mutate-trusted-orca-hooks'
import { InvalidArgumentError } from '../runtime/rpc/core'
import * as vmStore from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-mutations'
import { listEphemeralVmRuntimes } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { ShellRecipeDriver } from '../environment-providers/shell-recipe-driver'
import { provisionRecipeEnvironment } from '../ipc/ephemeral-vm/ephemeral-vm-provision-handler'
import { getRuntimeOwnedSshTargetId } from '../ssh/targets/ssh-target-runtime-ownership'
import * as runtimeSsh from './runtime-ssh'
import { createProviderWorkspace } from './provider-workspace-create'

vi.mock('electron', () => ({ app: {}, ipcMain: {} }))

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  removeTempDirs(dirs.splice(0))
})

it('refuses unattended repo recipes without an exact persisted VM recipe approval', async () => {
  const path = mkdtempSync(join(tmpdir(), 'orca-provider-trust-'))
  dirs.push(path)
  const config = join(path, 'orca.yaml')
  const recipe = `environmentRecipes:
  - id: dev
    name: Dev
    create: printf provision
    destroy: none
    passEnv: [ORCA_PROJECT_ID]
`
  writeFileSync(config, recipe)
  const repo = {
    id: 'repo',
    path,
    displayName: 'Repo',
    badgeColor: '#ffffff',
    addedAt: 1,
    gitRemoteIdentity: {
      canonicalKey: 'github.com/test/repo',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/test/repo.git'
    }
  }
  const approved = new Error('Reached provider setup')
  let trustedOrcaHooks: PersistedTrustedOrcaHooks = { repo: { all: { approvedAt: 1 } } }
  const flush = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test stops at the first access beyond the trust gate.
  const store = {
    getUI: () => ({ trustedOrcaHooks }),
    updateUI: (updates: Partial<PersistedUIState>) => {
      trustedOrcaHooks = updates.trustedOrcaHooks ?? {}
    },
    flushPendingOrThrowAsync: () => flush.promise,
    getSettings: () => {
      throw approved
    }
  } as unknown as Store
  const create = () =>
    createProviderWorkspace({
      store,
      repo,
      userDataPath: path,
      params: { target: { kind: 'recipe', id: 'dev' }, name: 'test' },
      getPluginService: async () => null
    })

  await expect(create()).rejects.toBeInstanceOf(InvalidArgumentError)
  const saving = mutateStoreTrustedOrcaHooks(store, {
    action: 'confirm',
    repoId: 'repo',
    kind: 'vmRecipe',
    contentHash: 'def9d86eb5f727c0bb884fb9a3471ee1fc66788907b590146de9d62fa0345cab'
  })
  try {
    await expect(create()).rejects.toBeInstanceOf(InvalidArgumentError)
  } finally {
    flush.resolve()
    await saving
  }
  await expect(create()).rejects.toBe(approved)
  writeFileSync(config, recipe.replace('    passEnv: [ORCA_PROJECT_ID]\n', ''))
  await expect(create()).rejects.toBeInstanceOf(InvalidArgumentError)
})

it('releases the new SSH registration when saving its VM association fails', async () => {
  const path = mkdtempSync(join(tmpdir(), 'orca-provider-rollback-'))
  dirs.push(path)
  const target = { label: 'VM', host: 'vm.invalid', port: 22, username: 'test' }
  const targets = new Set<string>()
  vi.spyOn(runtimeSsh, 'connectRuntimeOwnedSshTarget').mockImplementation(async ({ runtimeId }) => {
    const targetId = getRuntimeOwnedSshTargetId(runtimeId)
    targets.add(targetId)
    return { targetId, environmentId: 'environment-1', target: { ...target, id: targetId } }
  })
  vi.spyOn(runtimeSsh, 'removeRuntimeOwnedSshTarget').mockImplementation(async (id) => {
    if (id) {
      targets.delete(id)
    }
  })
  vi.spyOn(ShellRecipeDriver.prototype, 'runCreate').mockImplementation(async ({ context }) => ({
    ok: true,
    context: { ...context, recipeId: 'dev', repoPath: path },
    result: { schemaVersion: 1, connection: { type: 'ssh', target, projectRoot: '/test' } },
    stdout: '',
    stderr: ''
  }))
  const writeRuntimeStatus = vmStore.writeEphemeralVmRuntimeStatus
  vi.spyOn(vmStore, 'writeEphemeralVmRuntimeStatus').mockImplementation(async (...args) => {
    if (args[2].status === 'running' && targets.size === 1) {
      throw new Error('Save failed')
    }
    return writeRuntimeStatus(...args)
  })
  const repo = { id: 'repo', path, displayName: 'Repo', badgeColor: '#ffffff', addedAt: 1 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unconfigured project and local repo are all this path reads.
  const store = { getProjectHostSetups: () => [], getRepo: () => repo } as unknown as Store
  const reply = await provisionRecipeEnvironment({
    args: { repoId: 'repo', recipeId: 'dev' },
    recipe: { id: 'dev', name: 'Dev', create: 'unused', destroy: 'true' },
    userDataPath: path,
    repo,
    store
  })

  expect(reply).toMatchObject({ ok: false, error: 'Save failed' })
  expect([...targets]).toEqual([])
  expect(listEphemeralVmRuntimes(path)).toMatchObject([
    { status: 'cleaned', cleanupStatus: 'succeeded' }
  ])
})
