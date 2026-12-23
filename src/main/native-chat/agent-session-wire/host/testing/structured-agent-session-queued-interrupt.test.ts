import { afterEach, describe, expect, it } from 'vitest'
import { openBatchTurn } from './structured-agent-session-queue-batch.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig

/** What the provider was handed, in order. */
const dispatched = () =>
  rig.dispatch.mock.calls.map(([call]) => {
    const words = call.body.blocks
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
    return call.interruptPriority ? `${words} (interrupt)` : words
  })

/** A running turn with a steer the agent has not read yet, then Interrupt & send. */
async function interruptBehindUnreadSteer() {
  rig = await createQueuedMessageTestRig()
  await openBatchTurn(rig)
  const steer = rig.send('steer')
  await steer.result
  await eventually(() => expect(dispatched()).toContain('steer'))
  return { steer, interrupt: rig.send('stop that', 'interrupt') }
}

describe('Interrupt & send while an earlier send is unread', () => {
  afterEach(() => rig.dispose())

  it('reaches the agent at once, in order, and only once', async () => {
    const { steer, interrupt } = await interruptBehindUnreadSteer()
    await interrupt.result
    await eventually(() =>
      expect(dispatched().slice(1)).toEqual(['steer', 'stop that (interrupt)'])
    )
    await rig.settleAccepted(steer.id, 'steer')
    await rig.settleAccepted((await rig.handoff(interrupt.id))!.clientMessageId, 'interrupt')
    expect(dispatched()).toHaveLength(3)
    expect(await rig.drafts()).toEqual([])
  })

  it('no longer interrupts once Stop has ended what it aimed at', async () => {
    rig = await createQueuedMessageTestRig({ restartable: true })
    const first = await rig.workingSend()
    // Unaccepted opening send: the interrupt is still a card when Stop arrives.
    await rig.send('stop that', 'interrupt').result
    await rig.stop()
    await rig.settleAccepted(first, 'first').catch(() => {})
    const next = rig.send('new turn')
    await next.result
    await eventually(() => expect(dispatched()).toContain('new turn'))
    await rig.settleAccepted(next.id, 'next')
    await eventually(() => expect(dispatched()).toContain('stop that'))
    expect(dispatched()).not.toContain('stop that (interrupt)')
  })

  it('keeps interrupting when the held card is sent now', async () => {
    rig = await createQueuedMessageTestRig()
    const first = await rig.workingSend()
    const interrupt = rig.send('stop that', 'interrupt')
    await interrupt.result
    await rig.sendNow(interrupt.id)
    await rig.settleAccepted(first, 'first')
    await eventually(() => expect(dispatched()).toContain('stop that (interrupt)'))
  })
})
