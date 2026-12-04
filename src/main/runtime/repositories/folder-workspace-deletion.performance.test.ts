import { beforeEach, describe, expect, it, vi } from 'vitest'

const gateCalls: { worktreeId: string; runArchive: boolean }[] = []
let releaseHook!: () => void
let hookDeferred: Promise<void> = Promise.resolve()
let onGateEntered!: () => void
let gateEntered: Promise<void> = Promise.resolve()
let failNextHook = true

vi.mock('../../workspaces/removal/folder-workspace-archive-hook', () => ({
  gateFolderWorkspaceRemovalOnArchiveHook: async (args: {
    worktreeId: string
    runArchive: boolean
  }) => {
    gateCalls.push({ worktreeId: args.worktreeId, runArchive: args.runArchive })
    onGateEntered()
    if (args.runArchive) {
      await hookDeferred
      if (failNextHook) {
        throw new Error('Archive hook timed out')
      }
      return { ran: true }
    }
    return { ran: false }
  }
}))

import {
  deleteFolderWorkspaceRow,
  getInFlightFolderWorkspaceRemovalCount
} from './folder-workspace-deletion'
import type { RuntimeProjectGroupDependencies } from './runtime-project-group-controller'

function createDeps(): RuntimeProjectGroupDependencies {
  let deleted = false
  const workspace = {
    id: 'fw-1',
    projectGroupId: 'group-1',
    name: 'Folder 1',
    folderPath: '/tmp/folder-1'
  }
  const group = {
    id: 'group-1',
    name: 'Group 1',
    parentPath: '/tmp/group-1',
    repoIds: []
  }
  const store = {
    getFolderWorkspaces: () => (deleted ? [] : [workspace]),
    getProjectGroups: () => [group],
    getProjectGroup: (id: string) => (id === 'group-1' ? group : undefined),
    getBots: () => [],
    getWorkspaceSessionHostIds: () => [],
    removeFolderWorkspace: (id: string) => {
      if (id !== 'fw-1' || deleted) {
        return false
      }
      deleted = true
      return true
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal store double for deleteFolderWorkspaceRow coalescing test.
    getStore: () => store as never,
    resolveRepo: async () => {
      throw new Error('unexpected resolveRepo')
    },
    resolveFolderConnectionId: () => null,
    acquireFileWatcherRemoval: async () => ({ finish: async () => {} }),
    teardownFolderWorkspacePtys: async () => {},
    cleanupRemovedFolderWorkspaceState: async () => {},
    notifyReposChanged: () => {},
    emitWorktreeLifecycle: () => {}
  }
}

beforeEach(() => {
  gateCalls.length = 0
  failNextHook = true
  hookDeferred = new Promise<void>((resolve) => {
    releaseHook = resolve
  })
  gateEntered = new Promise<void>((resolve) => {
    onGateEntered = resolve
  })
})

describe('deleteFolderWorkspaceRow in-flight coalescing', () => {
  it.each([12, 120])(
    'coalesces N=%i overlapping failing deletes into one hook run, rejects differing concurrent options, and admits a live successor after settlement',
    async (count) => {
      const deps = createDeps()
      const overlapping = Array.from({ length: count }, () =>
        deleteFolderWorkspaceRow(deps, 'fw-1', { runHooks: true })
      )

      await gateEntered
      expect(gateCalls).toHaveLength(1)
      expect(getInFlightFolderWorkspaceRemovalCount()).toBe(1)

      // A differing concurrent request (skip hooks) fails fast instead of stacking in a FIFO queue.
      await expect(deleteFolderWorkspaceRow(deps, 'fw-1', { runHooks: false })).rejects.toThrow(
        'Folder workspace deletion already in progress: fw-1'
      )
      expect(gateCalls).toHaveLength(1)

      releaseHook()
      const settled = await Promise.allSettled(overlapping)
      expect(settled.every((entry) => entry.status === 'rejected')).toBe(true)
      expect(gateCalls).toHaveLength(1)
      expect(getInFlightFolderWorkspaceRemovalCount()).toBe(0)

      // After settlement, a live successor proceeds immediately.
      const skipped = await deleteFolderWorkspaceRow(deps, 'fw-1', { runHooks: false })
      expect(skipped).toEqual({ deleted: true, archiveHookRan: false })
      expect(gateCalls).toHaveLength(2)
      expect(getInFlightFolderWorkspaceRemovalCount()).toBe(0)
    }
  )
})
