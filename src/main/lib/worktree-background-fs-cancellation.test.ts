import { expect, it } from 'vitest'
import { withBackgroundWorktreeFsSlot } from './worktree-background-fs-semaphore'

it('honors cancellation delivered while an immediately granted permit is awaited', async () => {
  const controller = new AbortController()
  const result = withBackgroundWorktreeFsSlot(async () => 'completed', {
    signal: controller.signal
  })
  controller.abort(new Error('scan cancelled'))

  await expect(result).rejects.toThrow('scan cancelled')
})
