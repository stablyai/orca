import { afterEach, describe, expect, it } from 'vitest'
import { acpInitializedDialect } from '../acp-dialects/acp-steering-dialect'
import { DROID_ACP_DIALECT } from '../acp-dialects/droid-dialect'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { createAgyHarness, disposeAgyHarnesses } from './acp-structured-turns-steer.test-support'

afterEach(disposeAgyHarnesses)

type Harness = Awaited<ReturnType<typeof createAgyHarness>>
const ALLOW = [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }]

/** m1 streaming, m2 sent while it does, then the step's end: m2 waits for the next output. */
async function anchored(): Promise<Harness> {
  const h = await createAgyHarness()
  h.send('m1', 'first question')
  await tick()
  h.reply('Reading.')
  await tick()
  h.send('m2', 'follow-up')
  await tick()
  h.usage()
  await tick()
  expect(h.turns.heldSends).toContain('m2')
  return h
}

function permission(h: Harness, toolCallId: string, sessionId?: string): void {
  h.request('session/request_permission', {
    toolCall: { toolCallId, title: 'Run ls', status: 'pending' },
    options: ALLOW,
    ...(sessionId ? { sessionId } : {})
  })
}

describe('cards that show agy reading waiting messages', () => {
  it('a permission card for a tool call not seen yet releases them', async () => {
    const h = await anchored()
    permission(h, 'call-new')
    await tick()
    expect(h.turns.heldSends).not.toContain('m2')
  })

  it('a permission card for a tool call already seen does not', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.usage()
    h.toolCall('call-seen')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    permission(h, 'call-seen')
    await tick()
    expect(h.turns.heldSends).toContain('m2')
  })

  it('a question card releases them even for a call already seen', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.usage()
    h.toolCall('interaction_1')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    expect(h.turns.heldSends).toContain('m2')
    permission(h, 'interaction_1')
    await tick()
    expect(h.turns.heldSends).not.toContain('m2')
  })

  it("another session's card releases nothing", async () => {
    const h = await anchored()
    expect(() => permission(h, 'call-new', 'other-session')).toThrow()
    await tick()
    expect(h.turns.heldSends).toContain('m2')
  })
})

describe('a message sent after a step whose tool calls all finished', () => {
  it('is read at the next output, not after another step', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.reply('Reading.')
    h.usage()
    h.toolCall('call-1')
    h.toolDone('call-1')
    await tick()
    h.send('m2', 'follow-up')
    await tick()
    expect(h.turns.heldSends).toContain('m2')
    h.reply('Answer to m2.')
    await tick()
    expect(h.turns.heldSends).not.toContain('m2')
  })
})

describe('an agent that answers overlapping prompts only together', () => {
  it('ends the running turn at the read point, so the steer is answered in its own turn', async () => {
    const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
    h.send('m1', 'write an essay')
    await tick()
    h.reply('Essay.')
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    h.usage()
    h.reply('STEERED')
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])

    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    h.agent.reply(h.prompts[1]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1', 'm2'])
    expect(h.replies()).toEqual([
      { text: 'Essay.', turn: 'm1' },
      { text: 'STEERED', turn: 'm2' }
    ])
    expect(h.turns.running).toBe(false)
  })

  it('keeps the running turn open until the agent streams after a steer it may still refuse', async () => {
    const h = await createAgyHarness({ answersEarlier: false, dialect: DROID_ACP_DIALECT })
    h.send('m1', 'write an essay')
    await tick()
    h.reply('Essay.')
    h.usage()
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    expect(h.endedTurns()).toEqual([])

    h.agent.fail(h.prompts[1]!, -32602, 'Invalid prompt')
    await tick()
    expect(h.endedTurns()).toEqual([])
    expect(h.turns.running).toBe(true)
    h.reply(' More essay.')
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
    expect(h.replies()).toEqual([{ text: 'Essay. More essay.', turn: 'm1' }])
  })

  it('sends no overlapping prompt to a build that does not advertise it', async () => {
    const advertised = { _meta: { factory: { promptWhileRunning: true } } }
    expect(
      acpInitializedDialect(DROID_ACP_DIALECT, {
        protocolVersion: 1,
        agentCapabilities: advertised
      })
    ).toBe(DROID_ACP_DIALECT)
    const dialect = acpInitializedDialect(DROID_ACP_DIALECT, {
      protocolVersion: 1,
      agentCapabilities: { _meta: { factory: { modelsList: true } } }
    })
    const h = await createAgyHarness({ answersEarlier: false, dialect })
    h.send('m1', 'write an essay')
    await tick()
    h.send('m2', 'stop and reply STEERED')
    await tick()
    expect(h.prompts).toHaveLength(1)
  })
})

describe('frames that never release waiting messages', () => {
  it('a late chunk of a message from a turn that already ended', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.replyAs('msg-a', 'First answer.')
    h.usage()
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])

    h.send('m2', 'second question')
    await tick()
    h.reply('Reading.')
    await tick()
    h.send('m3', 'follow-up')
    h.usage()
    await tick()
    h.replyAs('msg-a', ' (late)')
    await tick()
    expect(h.turns.heldSends).toContain('m3')
    h.reply('Answer to m3.')
    await tick()
    expect(h.turns.heldSends).not.toContain('m3')
  })

  it('the output that released one group stays open for the next message', async () => {
    const h = await anchored()
    h.reply('Answer to m2.')
    await tick()
    expect(h.endedTurns()).toEqual(['m1'])
    // The reply that read m2 is still open, so m3 waits out its step.
    h.send('m3', 'another')
    await tick()
    expect(h.turns.heldSends).toContain('m3')
    h.usage()
    h.reply('Answer to m3.')
    await tick()
    expect(h.turns.heldSends).not.toContain('m3')
  })

  it('a new prompt forgets the tool calls of the last one', async () => {
    const h = await createAgyHarness()
    h.send('m1', 'first question')
    await tick()
    h.usage()
    h.toolCall('call-1')
    h.toolDone('call-1')
    h.reply('Done.')
    h.usage()
    h.agent.reply(h.prompts[0]!, { stopReason: 'end_turn' })
    await tick()

    h.send('m2', 'second question')
    await tick()
    h.reply('Reading.')
    await tick()
    h.send('m3', 'follow-up')
    h.usage()
    await tick()
    h.toolCall('call-1')
    await tick()
    expect(h.turns.heldSends).not.toContain('m3')
  })
})
