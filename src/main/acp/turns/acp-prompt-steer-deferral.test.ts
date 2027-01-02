import { afterEach, describe, expect, it } from 'vitest'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)

const WAITING_PROMPT_ERROR =
  "Can't add this prompt to session acp-sess-1: the running prompt is waiting for a permission or question answer; answer it or send session/cancel, then send this prompt again"
const CANCELLING_PROMPT_ERROR =
  "Can't add this prompt to session acp-sess-1: the running prompt is being cancelled; wait for it to finish, then send this prompt again"

function promptText(frame: { params?: unknown }): string {
  if (!frame.params || typeof frame.params !== 'object' || !('prompt' in frame.params)) {
    return ''
  }
  const { prompt } = frame.params
  if (!Array.isArray(prompt)) {
    return ''
  }
  for (const block of prompt) {
    if (
      block &&
      typeof block === 'object' &&
      'type' in block &&
      block.type === 'text' &&
      'text' in block &&
      typeof block.text === 'string'
    ) {
      return block.text
    }
  }
  return ''
}

describe('Antigravity concurrent prompt steer deferral', () => {
  it('holds concurrent steers while a permission check is pending and wakes delivery once settled', async () => {
    const prompts = new AcpStructuredPrompts(
      () => null,
      () => true
    )
    let queueWakes = 0
    const h = await createAgyHarness({
      answersEarlier: false,
      hasPendingRequests: () => prompts.hasPendingRequests,
      bindPendingRequestsSettled: (listener) => prompts.setOnSettled(listener),
      onQueueBoundary: () => {
        queueWakes += 1
      }
    })

    h.send('m1', 'first')
    await tick()
    expect(h.turns.takesSteerNow).toBe(true)

    const release = prompts.beginPending()
    expect(h.turns.takesSteerNow).toBe(false)
    h.send('m2', 'Worker is waiting for permission')
    await tick()

    expect(h.prompts.map(promptText)).toEqual(['first'])
    expect([...h.turns.heldSends]).toEqual(['m2'])
    expect(h.settled()).toEqual({ m1: 'sent' })

    release()
    await tick()

    expect(queueWakes).toBe(1)
    expect(h.prompts.map(promptText)).toEqual(['first', 'Worker is waiting for permission'])

    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()

    expect(h.settled()).toEqual({ m2: 'in m1', m1: 'sent' })
    expect(h.turns.running).toBe(false)
  })

  it('defers a waiting-for-permission steer refusal in FIFO order and delivers when settled', async () => {
    const prompts = new AcpStructuredPrompts(
      () => null,
      () => true
    )
    const h = await createAgyHarness({
      answersEarlier: false,
      hasPendingRequests: () => prompts.hasPendingRequests,
      bindPendingRequestsSettled: (listener) => prompts.setOnSettled(listener)
    })

    h.send('m1', 'first')
    await tick()
    h.send('m2', 'worker-escalation')
    await tick()
    expect(h.prompts.map(promptText)).toEqual(['first', 'worker-escalation'])

    // Stdio race: agy rejects the steer because it just paused on a permission prompt.
    const release = prompts.beginPending()
    h.agent.fail(h.prompts[1]!, -32000, WAITING_PROMPT_ERROR)
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent' })
    expect([...h.turns.heldSends]).toEqual(['m2'])
    expect(h.turns.takesSteerNow).toBe(false)

    // A later message stays behind the deferred escalation in FIFO order.
    h.send('m3', 'follow-up')
    await tick()
    expect(h.prompts.map(promptText)).toEqual(['first', 'worker-escalation'])

    release()
    await tick()

    expect(h.prompts.map(promptText)).toEqual([
      'first',
      'worker-escalation',
      'worker-escalation',
      'follow-up'
    ])

    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[2]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[3]!, { stopReason: 'end_turn' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'in m1', m3: 'in m1' })
    expect(h.turns.running).toBe(false)
  })

  it('defers a cancelling-prompt steer refusal until the active prompt ends without rejecting', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first')
    await tick()
    h.send('m2', 'first-mail')
    h.send('m3', 'second-mail')
    await tick()

    h.agent.fail(h.prompts[1]!, -32000, CANCELLING_PROMPT_ERROR)
    h.agent.fail(h.prompts[2]!, -32000, CANCELLING_PROMPT_ERROR)
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent' })
    expect([...h.turns.heldSends]).toEqual(['m2', 'm3'])
    expect(h.turns.takesSteerNow).toBe(false)
    expect(h.prompts).toHaveLength(3)

    // Active prompt finishes cancelling -> deferred steers start cleanly in original FIFO order.
    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    await tick()

    expect(h.prompts.slice(3).map(promptText)).toEqual(['first-mail', 'second-mail'])

    h.agent.reply(h.prompts[3]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[4]!, { stopReason: 'end_turn' })
    await tick()

    expect(h.settled()).toEqual({ m1: 'sent', m2: 'sent', m3: 'in m2' })
    expect(h.turns.running).toBe(false)
  })

  it('withdraws deferred steers cleanly on Stop while keeping non-transient refusals rejected', async () => {
    const h = await createAgyHarness({ answersEarlier: false })
    h.send('m1', 'first')
    await tick()
    h.send('m2', 'deferred-mail')
    await tick()

    h.agent.fail(h.prompts[1]!, -32000, WAITING_PROMPT_ERROR)
    await tick()
    expect(h.settled()).toEqual({ m1: 'sent' })

    h.turns.stop(5_000)
    await tick()
    expect(h.settled()).toEqual({ m1: 'sent', m2: 'rejected' })

    h.agent.reply(h.prompts[0]!, { stopReason: 'cancelled' })
    await tick()
    expect(h.turns.running).toBe(false)

    // Non-transient provider refusal still rejects immediately.
    h.send('m3', 'next')
    await tick()
    h.send('m4', 'bad-prompt')
    await tick()
    h.agent.fail(h.prompts[3]!, -32602, 'Invalid prompt')
    await tick()
    expect(h.settled()).toMatchObject({ m4: 'rejected' })
  })
})
