import { describe, expect, it } from 'vitest'
import { registerWorktreeMetadataHandlers } from './register-worktree-metadata-handlers'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'

describe('worktrees:listLineage revision gating', () => {
  it('returns unchanged when sinceRevision matches and returns a new revision after lineage or full writes', async () => {
    const listeners: ((domains: readonly string[] | undefined) => void)[] = []
    const lineage = {
      'repo::/wt': { parentWorktreeId: 'repo::/parent', createdAt: 1 }
    }

    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const ipc: IpcHandleRegistrar = {
      handle: (channel, handler) => {
        handlers.set(channel, handler as (...args: unknown[]) => unknown)
      }
    }

    const context = {
      mainWindow: {},
      store: {
        onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => {
          listeners.push(listener)
          return () => {}
        },
        getAllWorktreeLineage: () => lineage,
        getAllWorkspaceLineage: () => ({}),
        getAllCrossStoreWorkspaceLineage: () => ({})
      },
      runtime: {
        readStoreInstallationId: async () => 'install-1'
      }
    } as unknown as WorktreeIpcContext

    registerWorktreeMetadataHandlers(context, ipc)
    const listLineage = handlers.get('worktrees:listLineage')!

    const first = (await listLineage({})) as {
      unchanged?: boolean
      revision?: string
      lineage?: Record<string, unknown>
    }
    expect(first.unchanged).toBeUndefined()
    expect(typeof first.revision).toBe('string')
    expect(first.lineage).toEqual(lineage)

    // Unrelated domain write must not bump lineage revision.
    for (const listener of listeners) {
      listener(['settings', 'worktreeMeta'])
    }

    const second = (await listLineage({}, { sinceRevision: first.revision })) as {
      unchanged?: boolean
      revision?: string
    }
    expect(second).toEqual({ unchanged: true, revision: first.revision })

    // Lineage domain write bumps revision and sends full payload again.
    for (const listener of listeners) {
      listener(['workspaceLineageByChildKey'])
    }

    const third = (await listLineage({}, { sinceRevision: first.revision })) as {
      unchanged?: boolean
      revision?: string
      lineage?: Record<string, unknown>
    }
    expect(third.unchanged).toBeUndefined()
    expect(third.revision).not.toBe(first.revision)
    expect(third.lineage).toEqual(lineage)

    // Whole-profile save (domains === undefined) also bumps revision.
    for (const listener of listeners) {
      listener(undefined)
    }

    const fourth = (await listLineage({}, { sinceRevision: third.revision })) as {
      unchanged?: boolean
      revision?: string
    }
    expect(fourth.unchanged).toBeUndefined()
    expect(fourth.revision).not.toBe(third.revision)
  })
})
