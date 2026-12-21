// Both retired-name listings (desktop IPC and the runtime RPC) serve the new-workspace dialog: passive reads (E9).
import { expect, it, vi } from 'vitest'
import type * as Retirement from './worktree-name-retirement'
import type { IpcHandleRegistrar } from '../../../ipc/lazy-ipc-handle-group'
import type { WorktreeIpcContext } from '../../../ipc/worktrees/worktree-ipc-context'

const getRetiredNameRegistryForRepo = vi.fn(async (..._args: unknown[]) => ({
  names: [],
  exhaustedTiers: 0
}))

vi.mock('./worktree-name-retirement', async (importOriginal) => ({
  ...(await importOriginal<typeof Retirement>()),
  hasRetiredNameRegistryStore: () => true,
  getRetiredNameRegistryForRepo: (...args: unknown[]) => getRetiredNameRegistryForRepo(...args)
}))

import { registerWorktreeCatalogHandlers } from '../../../ipc/worktrees/listing/register-worktree-catalog-handlers'
import { RuntimeManagedWorktreeQueries } from '../../../runtime/workspaces/catalog/runtime-managed-worktree-queries'

const repo = { id: 'repo-a', path: 'C:\\src\\a' }
const store = { getRepo: () => repo, getRepos: () => [repo], getSettings: () => ({}) }

it('lists retired names for the desktop dialog as a passive read', async () => {
  const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (channel: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(channel, handler)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the store.
  const context = { store } as unknown as WorktreeIpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handle is called.
  registerWorktreeCatalogHandlers(context, ipc as unknown as IpcHandleRegistrar)

  await handlers.get('worktrees:listRetiredNames')!(null, { repoId: 'repo-a' })

  expect(getRetiredNameRegistryForRepo.mock.calls.at(-1)?.[4]).toEqual({ passive: true })
})

it('lists retired names for a runtime client as a passive read', async () => {
  const queries = new RuntimeManagedWorktreeQueries(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listRetiredNames reads only getStore and resolveRepo.
    { getStore: () => store, resolveRepo: async () => repo } as unknown as ConstructorParameters<
      typeof RuntimeManagedWorktreeQueries
    >[0]
  )

  await queries.listRetiredNames('repo-a')

  expect(getRetiredNameRegistryForRepo.mock.calls.at(-1)?.[4]).toEqual({ passive: true })
})
