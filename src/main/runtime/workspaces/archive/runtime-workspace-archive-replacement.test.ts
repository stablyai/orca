import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type * as WorkspaceArchiveCheckout from './workspace-archive-checkout'
import { RuntimeWorkspaceArchive } from './runtime-workspace-archive'

const { unmarkArchiveMock } = vi.hoisted(() => ({
  unmarkArchiveMock: vi.fn(async () => {})
}))

vi.mock('./workspace-archive-checkout', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceArchiveCheckout>()
  return {
    ...actual,
    resolveArchivableCheckout: async () => ({ hostId: LOCAL_EXECUTION_HOST_ID }),
    unmarkArchiveIfCheckoutRemains: unmarkArchiveMock
  }
})

it('unmarks archive state and rejects when archive removal hits replacementCheckoutAtPath', async () => {
  const target = { id: 'repo-1::/tmp/checkout', repoId: 'repo-1', path: '/tmp/checkout' }
  const store = partialRuntimeStore({})

  const runtime = Object.create(RuntimeWorkspaceArchive.prototype) as {
    requireStore: () => typeof store
    resolveWorktreeRemovalTarget: () => Promise<typeof target>
    exclusiveArchiveOperation: <T>(_id: string, fn: () => Promise<T>) => Promise<T>
    removeManagedWorktree: () => Promise<{ replacementCheckoutAtPath: true }>
    archiveManagedWorktree: RuntimeWorkspaceArchive['archiveManagedWorktree']
  }
  runtime.requireStore = () => store
  runtime.resolveWorktreeRemovalTarget = async () => target
  runtime.exclusiveArchiveOperation = async (_id, fn) => fn()
  runtime.removeManagedWorktree = async () => ({ replacementCheckoutAtPath: true })

  await expect(runtime.archiveManagedWorktree(`id:${target.id}`)).rejects.toThrow(
    'A replacement checkout appeared at this path, so the workspace was not archived.'
  )
  expect(unmarkArchiveMock).toHaveBeenCalledWith(store, target, LOCAL_EXECUTION_HOST_ID)
})
