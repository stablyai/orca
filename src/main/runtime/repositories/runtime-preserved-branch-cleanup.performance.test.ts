// Perf contract (#51992): the eager runtime cleanup registry must not load the force-delete chunk, or
// the refusal copy it brings, until a force-delete runs. A static import of either fails this.
import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../construction/runtime-store-contract'

const CHUNK = './runtime-preserved-branch-force-delete'
const REFUSAL = '../../../shared/git/branches/preserved-branch-force-delete-refusal'

afterEach(() => {
  vi.doUnmock(CHUNK)
  vi.doUnmock(REFUSAL)
  vi.resetModules()
})

it('loads the force-delete chunk once, on the first force-delete', async () => {
  vi.resetModules()
  const loads = { chunk: 0, refusal: 0 }
  vi.doMock(CHUNK, async (importOriginal) => {
    loads.chunk++
    return importOriginal()
  })
  vi.doMock(REFUSAL, async (importOriginal) => {
    loads.refusal++
    return importOriginal()
  })
  const { RuntimePreservedBranchCleanup } = await import('./runtime-preserved-branch-cleanup')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal path reads only getRepos and getRepo.
  const store = { getRepos: () => [], getRepo: () => undefined } as unknown as RuntimeStore
  const cleanup = new RuntimePreservedBranchCleanup(() => store)

  cleanup.remember(
    'repo1::/tmp/wt',
    undefined,
    { preservedBranch: { branchName: 'b', head: 'h' } },
    undefined,
    undefined
  )
  cleanup.preserveHead(undefined, 'h')
  cleanup.delete('repo2::/tmp/wt')
  expect(loads).toEqual({ chunk: 0, refusal: 0 })

  await expect(cleanup.forceDelete('id:repo1::/tmp/wt', 'b', 'h')).rejects.toThrow('repo_not_found')
  await expect(cleanup.forceDelete('id:repo1::/tmp/wt', 'b', 'h')).rejects.toThrow('repo_not_found')
  expect(loads).toEqual({ chunk: 1, refusal: 1 })
})
