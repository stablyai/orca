import { describe, expect, it } from 'vitest'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { makeWorktree } from '../slices/worktrees/worktree.test-fixture'
import { projectRemovalMayDestroyRecipeVm } from './recipe-vm-project-removal'

const REPO = { id: 'app', connectionId: null }
const HOST = 'runtime:server'
const SERVER = publicRuntimeEnvironment({ id: 'server' })
const CHECKOUT = makeWorktree({
  id: 'app::/app',
  repoId: 'app',
  hostId: HOST,
  isMainWorktree: true
})
// What startup restores from a saved session before the server lists its worktrees.
const RESTORED = makeWorktree({ id: 'app::/app/fix', repoId: 'app', hostId: HOST, head: '' })

// Guards the promise that project folders stay on disk: a wrong "false" hides that a VM is destroyed.
describe('projectRemovalMayDestroyRecipeVm', () => {
  it('stays true until the server row and its worktrees are both loaded', () => {
    const mayDestroy = (
      runtimeEnvironments: (typeof SERVER)[],
      worktrees: (typeof CHECKOUT)[]
    ): boolean =>
      projectRemovalMayDestroyRecipeVm(
        { runtimeEnvironments, worktreesByRepo: { app: worktrees } },
        REPO,
        HOST
      )

    expect(mayDestroy([], [CHECKOUT])).toBe(true)
    expect(mayDestroy([SERVER], [])).toBe(true)
    expect(mayDestroy([SERVER], [RESTORED])).toBe(true)
    expect(mayDestroy([SERVER], [{ ...CHECKOUT, hostId: 'local' }])).toBe(true)
    expect(mayDestroy([SERVER], [CHECKOUT, RESTORED])).toBe(false)
  })

  it('is true for a loaded server that runs on a recipe VM', () => {
    const vmServer = publicRuntimeEnvironment({
      id: 'server',
      orcadDeployment: {
        sshTargetId: 'runtime-ssh-1',
        sshTargetGeneration: 1,
        localPort: 1,
        remotePort: 2
      }
    })
    expect(
      projectRemovalMayDestroyRecipeVm(
        { runtimeEnvironments: [vmServer], worktreesByRepo: { app: [CHECKOUT] } },
        REPO,
        HOST
      )
    ).toBe(true)
  })

  it('is false for local and SSH projects before anything loads', () => {
    const empty = { runtimeEnvironments: [], worktreesByRepo: {} }
    expect(projectRemovalMayDestroyRecipeVm(empty, REPO, 'local')).toBe(false)
    expect(
      projectRemovalMayDestroyRecipeVm(empty, { id: 'app', connectionId: 'box' }, 'ssh:box')
    ).toBe(false)
  })
})
