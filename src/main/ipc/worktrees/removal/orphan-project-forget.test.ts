import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { Store } from '../../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerRepoCatalogHandlers } from '../../repos/repo-catalog-handlers'
import { registerWorktreeForgetHandlers } from './register-worktree-forget-handlers'

const WORKTREE_ID = 'repo::/code/feature'

it.each(['local', 'ssh:box'] as const)(
  'refuses an orphan removal while %s still registers the project, before any teardown',
  async (hostId) => {
    const profileDir = mkdtempSync(join(tmpdir(), 'orphan-forget-'))
    installFakeAppEnvironment({ getPath: () => profileDir })
    const state = getDefaultPersistedState(profileDir)
    state.repos = [
      {
        id: 'repo',
        path: '/code/repo',
        displayName: 'repo',
        badgeColor: '',
        addedAt: 1,
        executionHostId: hostId,
        ...(hostId === 'ssh:box' ? { connectionId: 'box' } : {})
      }
    ]
    const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
    const store = new Store({
      dataFile: join(profileDir, 'orca-state.json'),
      profileStateAuthority: authority,
      initialAuthorityState: { authority, takeParsedState: () => state },
      skipLayoutOwnerLoadRepairs: true
    })
    onTestFinished(async () => {
      await store.freezeWritesAsync()
      rmSync(profileDir, { recursive: true, force: true })
    })
    store.setWorktreeMeta(hostWorktreeTarget({ id: WORKTREE_ID, hostId }), {
      displayName: 'feature'
    })

    const teardowns: string[] = []
    const runtime = {
      removeProject: async () => {
        teardowns.push('project')
      },
      parts: {
        stops: {
          stopTerminalsForWorktree: async () => {
            teardowns.push('terminals')
            return { stopped: 1 }
          }
        }
      }
    }
    const handlers = new Map<string, Parameters<IpcHandleRegistrar['handle']>[1]>()
    const ipc = {
      handle: (name: string, handler: Parameters<IpcHandleRegistrar['handle']>[1]) =>
        handlers.set(name, handler)
    }
    Reflect.apply(registerRepoCatalogHandlers, undefined, [null, store, runtime, ipc])
    Reflect.apply(registerWorktreeForgetHandlers, undefined, [
      { mainWindow: null, store, runtime, worktreeRemovalsInFlight: new Map() },
      ipc
    ])
    const invoke = async (channel: string, args: object): Promise<unknown> =>
      Reflect.apply(handlers.get(channel)!, undefined, [undefined, args])

    const orphanOnly = { hostId, requireOrphanedProject: true }
    await expect(
      invoke('worktrees:forgetLocal', {
        ...orphanOnly,
        worktreeId: WORKTREE_ID,
        requirePhysicalStop: true
      })
    ).rejects.toThrow('is tracked again')
    await expect(
      invoke('repos:removeForHost', { ...orphanOnly, repoId: 'repo', hostScoped: true })
    ).rejects.toThrow('is tracked again')

    expect(teardowns).toEqual([])
    expect(store.getRepos().map((repo) => repo.id)).toEqual(['repo'])
    expect(store.getWorktreeMetaForHost(WORKTREE_ID, hostId)?.displayName).toBe('feature')
  }
)
