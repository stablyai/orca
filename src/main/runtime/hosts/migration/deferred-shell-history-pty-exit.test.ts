import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'

// Nothing else retries until the next daemon start, and a missed install logs no error.
it('offers a migrated workspace its shell history once its last terminal exits', async () => {
  const offers: { worktreeId: string; shellsStillLive: boolean }[] = []
  const store = {
    getSettings: () => ({}),
    installDeferredOrcadMigrationShellHistory: (
      worktreeId: string,
      options: { worktreeHasLiveShells: (id: string) => boolean }
    ) => {
      offers.push({ worktreeId, shellsStillLive: options.worktreeHasLiveShells(worktreeId) })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a bare terminal exit reaches.
  const runtime = new OrcaRuntimeService(store as never)
  runtime.registerPty('pty-1', 'wt', null)
  runtime.registerPty('pty-2', 'wt', null)

  await runtime.onPtyExit('pty-1', 0)
  await runtime.onPtyExit('pty-2', 0)

  expect(offers).toEqual([
    { worktreeId: 'wt', shellsStillLive: true },
    { worktreeId: 'wt', shellsStillLive: false }
  ])
})
