import { afterEach, expect, it, vi } from 'vitest'
import { createRemovePendingWorktreeCreation } from './pending-worktree-creation'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps the VM of a dismissed create whose workspace already exists', async () => {
  const pending = makeVisiblePendingWorktreeCreation('creation-1')
  const request = { ...pending.request, ephemeralVmRuntimeId: 'vm-1' }
  let state = {
    pendingWorktreeCreations: {
      'creation-1': { ...pending, request, workspaceCreated: true }
    },
    activePendingCreationId: 'creation-1'
  } as unknown as AppState
  const set = ((updater: unknown) => {
    state =
      typeof updater === 'function'
        ? (updater as (s: AppState) => AppState)(state)
        : ({ ...state, ...(updater as object) } as AppState)
  }) as unknown as AppStoreSet
  const get = (() => state) as AppStoreGet
  const cleaned: string[] = []
  vi.stubGlobal('window', {
    ...globalThis.window,
    api: {
      ephemeralVm: {
        cleanup: async ({ runtimeId }: { runtimeId: string }) => {
          cleaned.push(runtimeId)
        }
      }
    }
  })

  createRemovePendingWorktreeCreation(set, get)('creation-1')
  await Promise.resolve()

  expect(cleaned).toEqual([])
  expect(state.pendingWorktreeCreations['creation-1']).toBeUndefined()
})
