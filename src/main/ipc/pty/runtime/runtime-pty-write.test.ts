import { expect, it } from 'vitest'
import { writePtyFromRuntimeController } from './runtime-pty-write'

it('refuses a settled write before it queues behind window-move held input', () => {
  const pending = new Map<string, Promise<void>>([['pane', new Promise<void>(() => {})]])
  const deps = { pendingHeldInputWriteByPty: pending }
  expect(
    writePtyFromRuntimeController(deps, 'pane', 'draft', 'launch', {
      waitForSettlement: true,
      refuseBehindHeldInput: true
    })
  ).toEqual({ outcome: 'refused', reason: 'held_input_pending' })
  expect(
    writePtyFromRuntimeController(deps, 'pane', 'draft', 'launch', { refuseBehindHeldInput: true })
  ).toBe(false)
})
