import { describe, expect, it } from 'vitest'
import type { EphemeralVmRuntimeRecord } from '../../../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { projectEphemeralVmWorkspaceRuntimes } from './ephemeral-vm-lifecycle'

function record(id: string, repoId?: string): EphemeralVmRuntimeRecord {
  return {
    id,
    workspaceId: id,
    recipeId: 'recipe',
    ...(repoId ? { repoId } : {}),
    status: 'running',
    cleanupStatus: 'not_started',
    createdAt: 1,
    updatedAt: 1
  }
}

describe('projectEphemeralVmWorkspaceRuntimes', () => {
  it('exposes the recipe source repo shared by successive VM checkouts', () => {
    const runtimes = projectEphemeralVmWorkspaceRuntimes([
      record('vm-1', 'source'),
      record('vm-2', 'source'),
      record('vm-3')
    ])

    expect(runtimes['vm-1'].sourceRepoId).toBe('source')
    expect(runtimes['vm-2'].sourceRepoId).toBe('source')
    expect(runtimes['vm-3']).not.toHaveProperty('sourceRepoId')
  })
})
