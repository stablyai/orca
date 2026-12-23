import { describe, expect, it } from 'vitest'
import { withWorkerStartNext } from './receipt-next'

describe('withWorkerStartNext', () => {
  it('keeps the wake-on-reports next for a ready start without a hold', () => {
    expect(
      withWorkerStartNext({
        state: 'ready',
        turnStart: 'queued',
        dispatchId: 'dispatch_1'
      })
    ).toMatchObject({
      next: "Orca wakes you when workers report; end your turn when you're done."
    })
  })

  it('names the failed-turn hold on a ready start whose brief queued behind it', () => {
    expect(
      withWorkerStartNext({
        state: 'ready',
        stage: 'input_accepted',
        turnStart: 'queued',
        heldBy: 'failed_turn',
        dispatchId: 'dispatch_1'
      })
    ).toMatchObject({
      next: expect.stringContaining("The chat's last turn failed")
    })
    expect(
      withWorkerStartNext({
        state: 'ready',
        stage: 'input_accepted',
        turnStart: 'queued',
        heldBy: 'failed_turn',
        dispatchId: 'dispatch_1'
      })
    ).toMatchObject({
      next: expect.stringContaining('continues or resumes the chat')
    })
  })
})
