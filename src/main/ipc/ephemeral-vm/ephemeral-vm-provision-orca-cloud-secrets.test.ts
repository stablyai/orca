// Canary: Orca Cloud placement never resolves this computer's project secrets or env, and nothing env-shaped
// reaches the hosted create. Cloud secrets stay server-side. Upstream resolves build-stage project env into
// extraEnv for every other recipe; if a change starts doing that for Orca Cloud too, these fail loudly.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaVmRecipe } from '../../../shared/workspace-setup/orca-yaml-hook-types'

type HostedDriver = Parameters<typeof createHostedSandboxStepProvider>[0]
const SECRET = 'project-secret-value-from-this-computer'
const mocks = vi.hoisted(() => {
  const current: { recipe: unknown } = { recipe: null }
  return {
    current,
    resolveProjectRuntimeContext: vi.fn(async (_args: unknown) => ({
      env: { DEPLOY_TOKEN: 'unused' }
    })),
    provisionEphemeralVmRuntime: vi.fn(async (_args: unknown) => ({
      ok: false,
      start: { error: 'stop here', stdout: '', stderr: '' }
    }))
  }
})

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/orca-canary-user-data' } }))
vi.mock('../../runtime/project-context/project-runtime-context-resolver', () => ({
  resolveProjectRuntimeContext: mocks.resolveProjectRuntimeContext
}))
vi.mock('../../ephemeral-vm/runtime-service', () => ({
  provisionEphemeralVmRuntime: mocks.provisionEphemeralVmRuntime,
  cleanupEphemeralVmRuntime: vi.fn()
}))
vi.mock('./ephemeral-vm-recipe-context', () => ({
  getRecipeRepo: () => ({ ok: true, repo: { id: 'repo-1', path: '/work/app' } }),
  resolveRecipeForRepo: () => mocks.current.recipe
}))
vi.mock('../ephemeral-vm-cloud', () => ({
  buildEphemeralEnvironmentName: () => 'app',
  noteCloudCreatePhase: () => {},
  noteCloudCreateProvisionChunk: () => {},
  provisionRecipeMissing: async () => ({ error: 'missing' }),
  refuseOrcaCloudWithoutGithub: async () => null,
  withProviderRecipes: async () => []
}))

import { handleEphemeralVmProvision } from './ephemeral-vm-provision-handler'
import { runRecipeStep } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-step'
import { registerEphemeralVmRecipeStepProvider } from '../../../shared/ephemeral-vm-recipe-step-providers'
import { createHostedSandboxStepProvider } from '../../hosted-sandbox/hosted-sandbox-recipe'

const ORCA_CLOUD: OrcaVmRecipe = {
  id: 'cloud',
  name: 'Orca Cloud',
  create: 'orca-cloud',
  provider: 'orca-cloud'
}
const SHELL: OrcaVmRecipe = { id: 'vm', name: 'VM', create: './create.sh' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads sender.send for provision events.
const event = { sender: { send: () => {} } } as unknown as IpcMainInvokeEvent
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked recipe context is the only store reader.
const store = {} as Store

beforeEach(() => {
  mocks.resolveProjectRuntimeContext.mockClear()
  mocks.provisionEphemeralVmRuntime.mockClear()
})

describe('Orca Cloud provisioning and this computer’s secrets', () => {
  it('never resolves project runtime context or passes extraEnv for Orca Cloud', async () => {
    mocks.current.recipe = ORCA_CLOUD
    await handleEphemeralVmProvision(
      event,
      { repoId: 'repo-1', recipeId: 'cloud', projectId: 'project-1' },
      store
    )
    expect(mocks.resolveProjectRuntimeContext).not.toHaveBeenCalled()
    expect(mocks.provisionEphemeralVmRuntime).toHaveBeenCalledTimes(1)
    expect(mocks.provisionEphemeralVmRuntime.mock.calls[0]?.[0]).not.toHaveProperty('extraEnv')
  })

  it('still resolves it for other recipes (so the canary above is wired)', async () => {
    mocks.current.recipe = SHELL
    await handleEphemeralVmProvision(
      event,
      { repoId: 'repo-1', recipeId: 'vm', projectId: 'project-1' },
      store
    )
    expect(mocks.resolveProjectRuntimeContext).toHaveBeenCalledTimes(1)
    expect(mocks.provisionEphemeralVmRuntime.mock.calls[0]?.[0]).toMatchObject({
      extraEnv: { DEPLOY_TOKEN: 'unused' }
    })
  })

  it('hands a provider step no env, even when the recipe run carries one', async () => {
    const seen: unknown[] = []
    const unregister = registerEphemeralVmRecipeStepProvider('orca-cloud', async (step) => {
      seen.push(step)
      return { stdout: '{}', stderr: '', exitCode: 0, signal: null }
    })
    try {
      await runRecipeStep(
        { recipe: ORCA_CLOUD, repoPath: '/work/app', env: { DEPLOY_TOKEN: SECRET } },
        'create',
        '',
        { recipeId: 'cloud', repoPath: '/work/app', workspaceId: 'ws-1' }
      )
    } finally {
      unregister()
    }
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toHaveProperty('env')
    expect(JSON.stringify(seen[0])).not.toContain(SECRET)
  })

  it('sends the hosted create only its known, env-free fields', async () => {
    const creates: Record<string, unknown>[] = []
    const driver = {
      create: async (input: Record<string, unknown>) => {
        creates.push(input)
        return { result: { ok: true } }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create step calls only driver.create.
    const provider = createHostedSandboxStepProvider(driver as unknown as HostedDriver)
    await provider({
      mode: 'create',
      repoPath: '/work/app',
      context: {
        recipeId: 'cloud',
        repoPath: '/work/app',
        workspaceId: 'ws-1',
        workspaceName: 'app',
        idempotencyKey: 'k-1',
        branch: 'main'
      }
    })
    expect(creates).toHaveLength(1)
    const allowed = new Set([
      'workspaceId',
      'workspaceName',
      'idempotencyKey',
      'machineSize',
      'repo'
    ])
    expect(Object.keys(creates[0]!).filter((key) => !allowed.has(key))).toEqual([])
  })
})
