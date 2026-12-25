import { expect, it, vi } from 'vitest'
import { createStaleMouseTrackingGuard } from './stale-mouse-tracking-guard'

function pendingProof() {
  let ptyId = 'pty-1'
  const proof = Promise.withResolvers<boolean>()
  const resetInputModes = vi.fn()
  const guard = createStaleMouseTrackingGuard({
    getPtyId: () => ptyId,
    mayBeStale: () => true,
    confirmShellForeground: () => proof.promise,
    resetInputModes,
    now: () => 0
  })
  guard.observeUserInput(true)
  return {
    guard,
    resetInputModes,
    rebind: (next: string) => {
      ptyId = next
    },
    settle: async (confirmed: boolean) => {
      proof.resolve(confirmed)
      await new Promise((resolve) => setImmediate(resolve))
    }
  }
}

// A reset that outlives its proof switches the mouse off in a running program.
it('resets mouse tracking only while the shell-foreground proof still holds', async () => {
  const proven = pendingProof()
  await proven.settle(true)
  expect(proven.resetInputModes).toHaveBeenCalledOnce()

  const unproven = pendingProof()
  await unproven.settle(false)
  expect(unproven.resetInputModes).not.toHaveBeenCalled()

  const typedMeanwhile = pendingProof()
  typedMeanwhile.guard.observeUserInput(false)
  await typedMeanwhile.settle(true)
  expect(typedMeanwhile.resetInputModes).not.toHaveBeenCalled()

  const reboundMeanwhile = pendingProof()
  reboundMeanwhile.rebind('pty-2')
  await reboundMeanwhile.settle(true)
  expect(reboundMeanwhile.resetInputModes).not.toHaveBeenCalled()
})
