import { describe, expect, it, vi } from 'vitest'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { trackRunningNotebookKernel } from '../../../notebook/running-notebook-kernels'
import { killAllProcessesForWorktree, type WorktreeTeardownDeps } from './worktree-teardown'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these sweeps are switched off, so the provider is never called.
const localProvider = {} as IPtyProvider
const destructiveRemoval: WorktreeTeardownDeps = {
  localProvider,
  requirePhysicalStop: true,
  includeProviderInventory: false,
  includeLocalRegistry: false
}

function trackKernel(cwd: string) {
  let exit: () => void = () => {}
  const exited = new Promise<void>((resolve) => {
    exit = resolve
  })
  let stopRequested: () => void = () => {}
  const stopRequest = new Promise<void>((resolve) => {
    stopRequested = resolve
  })
  const shutdown = vi.fn(() => stopRequested())
  trackRunningNotebookKernel({ cwd, python: 'python3', shutdown, exited })
  return { shutdown, exit, stopRequest }
}

describe('killAllProcessesForWorktree notebook kernels', () => {
  it('stops kernels inside the checkout and waits for them to exit before it returns', async () => {
    const kernel = trackKernel('/work/wt1/notebooks')
    const sibling = trackKernel('/work/wt10/notebooks')
    let returned = false

    const teardown = killAllProcessesForWorktree('repo-1::/work/wt1', destructiveRemoval).then(
      () => {
        returned = true
      }
    )
    await kernel.stopRequest
    expect(kernel.shutdown).toHaveBeenCalledTimes(1)
    expect(returned).toBe(false)

    kernel.exit()
    await teardown
    expect(returned).toBe(true)
    expect(sibling.shutdown).not.toHaveBeenCalled()
    sibling.exit()
  })

  it.each([
    ['a best-effort reconciliation', { requirePhysicalStop: false }],
    [
      'a folder removal that keeps the directory',
      { requirePhysicalStop: false, closeStructuredSessions: true }
    ],
    ['a checkout on an SSH host', { resolvedConnectionId: 'ssh-1' }],
    ['a checkout in a runtime environment', { resolvedRuntimeEnvironmentId: 'env-1' }]
  ])('leaves kernels running for %s', async (_name, deps) => {
    const kernel = trackKernel('/work/wt2/notebooks')

    await killAllProcessesForWorktree('repo-1::/work/wt2', {
      ...destructiveRemoval,
      ...deps
    })

    expect(kernel.shutdown).not.toHaveBeenCalled()
    kernel.exit()
  })
})
