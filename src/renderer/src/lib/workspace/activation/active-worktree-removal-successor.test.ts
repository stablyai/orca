import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { leaveActiveWorktreeBeingDeleted } from './active-worktree-removal-successor'

const reset = (): void => useAppStore.setState(useAppStore.getInitialState(), true)
afterEach(reset)

const HOST = 'runtime:machine'
const MAIN = 'shop::/w/shop'
const LAST = 'shop::/w/last'
const OTHER = 'shop::/w/other'

type Machine = Pick<PublicKnownRuntimeEnvironment, 'source' | 'orcadDeployment'>
const pairedVm: Machine = { source: 'ephemeral-vm' }
const sshVm: Machine = {
  orcadDeployment: {
    kind: 'ssh',
    sshTargetId: 'runtime-ssh-vm',
    sshTargetGeneration: 1,
    localPort: 41000,
    remotePort: 6768
  }
}

function onScreenAfterDeleting(
  deleted: readonly string[],
  machine: Machine,
  place: { hostId: 'runtime:machine' | 'ssh:build'; runtimeOwnerEnvironmentId?: string } = {
    hostId: HOST
  }
): string | null {
  reset()
  const rows = [MAIN, LAST, OTHER].map((id) =>
    makeWorktree({ id, repoId: 'shop', isMainWorktree: id === MAIN, ...place })
  )
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: LAST,
    activeWorkspaceExecutionHostId: place.hostId,
    worktreesByRepo: { shop: rows },
    runtimeEnvironments: [
      {
        id: 'machine',
        name: 'Machine',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [],
        preferredEndpointId: 'ws',
        ...machine
      }
    ]
  })
  const targets = deleted.map((id) => ({ id, hostId: place.hostId }))
  useAppStore.getState().markWorktreesDeleting(targets)
  leaveActiveWorktreeBeingDeleted(targets)
  return useAppStore.getState().activeWorktreeId
}

// Race: opening the VM's main checkout starts a terminal on a machine Orca is destroying.
it('leaves a cloud VM its last workspace takes along, but not a machine that stays', () => {
  const both = [LAST, OTHER]
  expect(onScreenAfterDeleting(both, pairedVm)).toBeNull()
  expect(onScreenAfterDeleting(both, sshVm)).toBeNull()
  // A checkout on an SSH host that only the VM's own server reaches.
  expect(
    onScreenAfterDeleting(both, pairedVm, {
      hostId: 'ssh:build',
      runtimeOwnerEnvironmentId: 'machine'
    })
  ).toBeNull()

  expect(onScreenAfterDeleting([LAST], sshVm)).toBe(OTHER)
  expect(onScreenAfterDeleting(both, {})).toBe(MAIN)
})
