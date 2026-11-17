import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

const hosts = vi.hoisted(() => ({ byWorktree: new Map<string, string>() }))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getKnownExecutionHostIdForWorktree: (_state: unknown, id: string) => hosts.byWorktree.get(id)
}))
vi.mock('@/lib/orca-cloud/orca-cloud-environment-id', () => ({
  isOrcaCloudExecutionHostId: (hostId: string | undefined) => hostId === 'runtime:cloud-env'
}))

import { withActiveWorkspaceRunOn } from './active-workspace-run-on'
import { ORCA_CLOUD_RECIPE_ID } from '../../../../../shared/hosted-sandbox/orca-cloud-recipe-id'

hosts.byWorktree.set('cloud-wt', 'runtime:cloud-env')
hosts.byWorktree.set('local-wt', 'local')
hosts.byWorktree.set('ssh-wt', 'ssh:box')
const state = (activeWorktreeId: string | null) => ({ activeWorktreeId }) as AppState

describe('withActiveWorkspaceRunOn', () => {
  it('opens on Orca Cloud from a cloud workspace', () => {
    expect(withActiveWorkspaceRunOn({}, state('cloud-wt')).initialEphemeralVmRecipeId).toBe(
      ORCA_CLOUD_RECIPE_ID
    )
  })

  it('leaves local and SSH workspaces to the active project', () => {
    const data = { telemetrySource: 'shortcut' as const }
    expect(withActiveWorkspaceRunOn(data, state('local-wt'))).toBe(data)
    expect(withActiveWorkspaceRunOn(data, state('ssh-wt'))).toBe(data)
    expect(withActiveWorkspaceRunOn(data, state(null))).toBe(data)
  })

  it('never overrides a target the opener chose', () => {
    for (const data of [
      { initialRepoId: 'repo' },
      { initialEphemeralVmRecipeId: 'custom' },
      { recovery: { note: '', agent: null } }
    ]) {
      expect(withActiveWorkspaceRunOn(data, state('cloud-wt'))).toBe(data)
    }
  })
})
