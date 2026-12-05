import { expect, it, vi } from 'vitest'
import * as worktreeIdentity from '../../../../shared/worktree/host-qualified-identity'
import {
  lifecycleWorkspaceKey,
  markWorkspaceWorkerRemoval,
  withRevalidatedWorkerScope
} from './workspace-worker-lifecycle'

// #54943: a null-host admission must examine only its own key at either marker population.
it('bounds null-host lookup work and keeps host twins fenced', async () => {
  const id = 'repo::/target'
  const readScope = (key: string) => [key]
  const owner = { readWorkerWorkspaceScope: readScope }
  const admit = (key: string) =>
    withRevalidatedWorkerScope(
      owner,
      () => readScope(key),
      () => 'admitted'
    )

  for (const count of [100, 1000]) {
    const releaseUnrelated = Array.from({ length: count }, (_, index) =>
      markWorkspaceWorkerRemoval(owner, lifecycleWorkspaceKey(`repo::/marked/${index}`, 'local'))
    )
    const releaseLocal = markWorkspaceWorkerRemoval(owner, lifecycleWorkspaceKey(id, 'local'))
    const releaseSsh = markWorkspaceWorkerRemoval(owner, lifecycleWorkspaceKey(id, 'ssh:fixture'))
    const classify = vi.spyOn(worktreeIdentity, 'isWorktreeHostIdentity')
    try {
      await expect(admit('repo::/unrelated')).resolves.toBe('admitted')
      await expect(admit(id)).rejects.toThrow('This workspace is being removed')
      expect(classify.mock.calls).toEqual([['repo::/unrelated'], [id]])

      releaseLocal()
      await expect(admit(lifecycleWorkspaceKey(id, 'local'))).resolves.toBe('admitted')
      await expect(admit(id)).rejects.toThrow('This workspace is being removed')
      releaseSsh()
      await expect(admit(id)).resolves.toBe('admitted')
    } finally {
      classify.mockRestore()
      releaseLocal()
      releaseSsh()
      releaseUnrelated.forEach((release) => release())
    }
  }
})
