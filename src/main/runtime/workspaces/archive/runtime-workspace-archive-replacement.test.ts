import { expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '../../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type * as WorktreeListing from '../../../git/worktrees/catalog/worktree-listing'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type * as WorkspaceArchiveCheckout from './workspace-archive-checkout'
import { RuntimeWorkspaceArchive } from './runtime-workspace-archive'

const { listWorktreesStrictMock } = vi.hoisted(() => ({
  listWorktreesStrictMock: vi.fn(async () => {
    throw new Error('git worktree list failed')
  })
}))

vi.mock('../../../git/worktrees/catalog/worktree-listing', async (importOriginal) => {
  const actual = await importOriginal<typeof WorktreeListing>()
  return {
    ...actual,
    listWorktreesStrict: listWorktreesStrictMock
  }
})

vi.mock('./workspace-archive-checkout', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceArchiveCheckout>()
  return {
    ...actual,
    resolveArchivableCheckout: async () => ({ hostId: LOCAL_EXECUTION_HOST_ID })
  }
})

const target = { id: 'repo-1::/tmp/checkout', repoId: 'repo-1', path: '/tmp/checkout' }

function workspaceArchive(
  store: ReturnType<typeof partialRuntimeStore>,
  removal: RemoveWorktreeResult
): RuntimeWorkspaceArchive {
  const unused = (): never => {
    throw new Error('archiving does not reach this')
  }
  return new RuntimeWorkspaceArchive({
    requireStore: () => store,
    resolveRemovalTarget: async () => target,
    removeManagedWorktree: async () => removal,
    getLocalGitExecutionOptionArgs: unused,
    readSetupTrust: unused,
    invalidateScan: unused,
    notifyWorktreesChanged: unused,
    showManagedWorktree: unused,
    emitWorktreeLifecycle: unused
  })
}

it('clears archivedCheckout on replacementCheckoutAtPath even when the follow-up Git listing fails', async () => {
  const setWorktreeMeta = vi.fn()
  const store = partialRuntimeStore({
    getWorktreeMetaForHost: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: archive rollback reads only archivedCheckout.
      ({
        displayName: 'checkout',
        isArchived: true,
        archivedCheckout: {
          branch: 'feature',
          head: '1111111',
          archivedAt: 1,
          wasArchived: false
        }
      }) as unknown as WorktreeMeta,
    setWorktreeMeta
  })
  const archive = workspaceArchive(store, { replacementCheckoutAtPath: true })

  await expect(archive.archive(`id:${target.id}`)).rejects.toThrow(
    'A replacement checkout appeared at this path, so the workspace was not archived.'
  )
  expect(setWorktreeMeta).toHaveBeenCalledWith(
    hostWorktreeTarget({ id: target.id, hostId: LOCAL_EXECUTION_HOST_ID }),
    { isArchived: false, archivedCheckout: undefined }
  )
  expect(listWorktreesStrictMock).not.toHaveBeenCalled()
})

it('rolls the tentative archive mark back when Git could not confirm the vacated path', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: archive rollback reads only isArchived and archivedCheckout.
  let meta = {
    displayName: 'checkout',
    isArchived: true,
    archivedCheckout: { branch: 'feature', head: '1111111', archivedAt: 1, wasArchived: true }
  } as unknown as WorktreeMeta
  const store = partialRuntimeStore({
    getWorktreeMetaForHost: () => meta,
    setWorktreeMeta: (_target, patch) => {
      meta = { ...meta, ...patch }
      return meta
    }
  })
  const archive = workspaceArchive(store, {
    replacementCheckoutAtPath: true,
    replacementCheckoutUnconfirmed: true
  })

  await expect(archive.archive(`id:${target.id}`)).rejects.toThrow()

  expect(meta.archivedCheckout).toBeUndefined()
  expect(meta.isArchived).toBe(true)
})
