// Guards #103558: after a delete the VM is asked for its list once, whatever it still holds, and never for each
// workspace's Git state as #96877 did.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { upsertEphemeralVmRuntime } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { findVmKeptAfterDeletion } from './remaining-vm-workspaces'

async function callsAfterDelete(workspacesLeft: number): Promise<string[]> {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-vm-left-'))
  const calls: string[] = []
  try {
    upsertEphemeralVmRuntime(userDataPath, {
      id: 'vm',
      recipeId: 'dev',
      workspaceId: 'shop::/w/gone',
      runtimeEnvironmentId: 'vm-1',
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1,
      updatedAt: 1
    })
    await findVmKeptAfterDeletion(
      userDataPath,
      'vm',
      { workspaceId: 'shop::/w/gone', lastSeenWorkspaceId: undefined },
      1,
      async (_environmentId, method) => {
        calls.push(method)
        return {
          id: '1',
          ok: true,
          result: {
            worktrees: Array.from({ length: workspacesLeft }, (_, index) => ({
              id: `shop::/w/${index}`
            }))
          },
          _meta: { runtimeId: 'vm-1' }
        }
      }
    )
  } finally {
    removeTempDirs([userDataPath])
  }
  return calls
}

it('asks the VM once after a delete, for 10 workspaces left and for 100', async () => {
  expect(await callsAfterDelete(0)).toEqual(['worktree.list'])
  expect(await callsAfterDelete(10)).toEqual(['worktree.list'])
  expect(await callsAfterDelete(100)).toEqual(['worktree.list'])
})
