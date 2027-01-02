import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { getDefaultRepoHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'

const mocks = vi.hoisted(() => ({
  checkRuntimeHooks: vi.fn(),
  runtimeEnvironmentSupportsCapability: vi.fn()
}))

vi.mock('@/runtime/repo-hooks/runtime-hooks-client', () => ({
  checkRuntimeHooks: mocks.checkRuntimeHooks,
  checkRuntimeGroupHooks: vi.fn(),
  readRuntimeIssueCommand: vi.fn()
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: mocks.runtimeEnvironmentSupportsCapability
}))

import { readHookScriptContentForApproval } from './ensure-hooks-inspection'

function repo(
  executionHostId: Repo['executionHostId'],
  setup: string,
  commandSourcePolicy: 'local-only' | 'shared-only'
): Repo {
  return {
    id: 'repo',
    path: '/repo',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    ...(executionHostId ? { executionHostId } : {}),
    hookSettings: {
      ...getDefaultRepoHookSettings(),
      scripts: { ...getDefaultRepoHookSettings().scripts, setup },
      commandSourcePolicy
    }
  } satisfies Repo
}

describe('readHookScriptContentForApproval', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.runtimeEnvironmentSupportsCapability.mockResolvedValue(true)
    mocks.checkRuntimeHooks.mockResolvedValue({
      status: 'ok',
      hooks: { scripts: { setup: 'echo host setup' } }
    })
  })

  it('uses host policy for automation and workspace approval when client and host policies differ', async () => {
    const desktop = repo(undefined, 'echo local setup', 'local-only')
    const runtime = repo('runtime:env', '', 'shared-only')
    const store = createTestStore()
    seedStore(store, { repos: [desktop, runtime] })
    const state = store.getState()

    const automation = await readHookScriptContentForApproval({
      state,
      repoId: 'repo',
      scriptKind: 'setup',
      inspectedHostId: 'runtime:env',
      context: 'automation',
      createSource: { kind: 'base' }
    })
    const workspace = await readHookScriptContentForApproval({
      state,
      repoId: 'repo',
      scriptKind: 'setup',
      inspectedHostId: 'runtime:env',
      context: 'workspace',
      createSource: { kind: 'base' }
    })

    expect(automation).toEqual({ ok: true, scriptContent: 'echo host setup' })
    expect(workspace).toEqual(automation)
    expect(mocks.checkRuntimeHooks).toHaveBeenCalledTimes(2)
  })
})
