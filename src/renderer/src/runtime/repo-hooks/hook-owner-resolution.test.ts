import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getDefaultRepoHookSettings } from '../../../../shared/workspace-setup/repo-hook-settings-defaults'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { findHookPolicyRepo } from './hook-owner-resolution'

function repo(executionHostId: Repo['executionHostId'], policy: 'local-only' | 'run-both'): Repo {
  return {
    id: 'r1',
    path: '/p',
    displayName: 'r',
    badgeColor: '#000',
    addedAt: 0,
    ...(executionHostId ? { executionHostId } : {}),
    hookSettings: { ...getDefaultRepoHookSettings(), commandSourcePolicy: policy }
  }
}

describe('findHookPolicyRepo', () => {
  it('uses client setup settings only when the runtime accepts them', () => {
    const desktop = repo(undefined, 'run-both')
    const runtimeRow = repo('runtime:env-1', 'local-only')
    const state = { repos: [desktop, runtimeRow], projectGroups: [] }
    const hostId = toRuntimeExecutionHostId('env-1')
    expect(
      findHookPolicyRepo(state, 'r1', 'setup', hostId, true)?.hookSettings?.commandSourcePolicy
    ).toBe('run-both')
    expect(
      findHookPolicyRepo(state, 'r1', 'setup', hostId)?.hookSettings?.commandSourcePolicy
    ).toBe('local-only')
    expect(
      findHookPolicyRepo(state, 'r1', 'archive', hostId)?.hookSettings?.commandSourcePolicy
    ).toBe('local-only')
  })
})
