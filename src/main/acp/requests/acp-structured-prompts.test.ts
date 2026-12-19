import { afterEach, describe, expect, it } from 'vitest'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { AcpStructuredPrompts } from './acp-structured-prompts'

const SESSION = 'native-session'
const CHILD_UUID = '11111111-2222-3333-4444-555555555555'
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function questionParams(extra: Record<string, unknown> = {}) {
  return {
    sessionId: SESSION,
    mode: 'form',
    message: 'The agent has a question.',
    requestedSchema: {
      type: 'object',
      properties: {
        q1: {
          type: 'string',
          title: 'How would you like to proceed?',
          oneOf: [
            { const: '1', title: 'Option A' },
            { const: '2', title: 'Option B' }
          ]
        }
      }
    },
    ...extra
  }
}

describe('ACP prompt lifecycle invariants', () => {
  it('keeps an outlivesTurn question pending and answerable across turn.end when scopeItemIds places it into that turn', async () => {
    const rig = await createQueuedMessageTestRig()
    disposals.push(() => rig.dispose())
    const sink = providerTimelineSink(rig.providerEvents())!
    const lane = new AcpStructuredLane({
      sink,
      sessionId: HOST_TEST_SESSION,
      agent: 'antigravity',
      agentName: 'Antigravity',
      generation: 'gen-1',
      providerSessionId: SESSION,
      dialect: ANTIGRAVITY_ACP_DIALECT,
      logger: createStructuredAgentSessionLogger(),
      onInputAccepted: () => {},
      onFailed: () => {}
    })
    disposals.push(async () => lane.dispose())
    const prompts = new AcpStructuredPrompts(
      () => lane,
      () => true
    )

    const childCallId = `${CHILD_UUID}:call-1`
    lane.apply([
      { type: 'turn.open', turn: 'turn-1', at: 1000 },
      {
        type: 'item.open',
        item: `tool:${childCallId}`,
        body: {
          kind: 'tool-call',
          callId: childCallId,
          name: 'ask_question',
          input: { questions: [] },
          state: 'running'
        },
        join: { thread: SESSION, turn: 'turn-1' }
      }
    ])
    // Child-agent elicitation uses thread scope with scopeItems pointing at the turn-1 tool row.
    const reply = prompts.handle(
      'elicitation/create',
      questionParams({ toolCallId: childCallId }),
      {
        id: '1',
        signal: new AbortController().signal
      }
    )
    lane.apply([{ type: 'turn.end', turn: 'turn-1', state: 'completed', at: 2000 }])
    await sink.written?.()

    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history.ok).toBe(true)
    const question = history.ok
      ? history.page.items.find((item) => item.body.kind === 'question')
      : undefined
    expect(question?.body).toMatchObject({
      kind: 'question',
      resolution: { state: 'pending' }
    })

    await prompts.answer({
      itemId: question!.itemId,
      response: { kind: 'answers', answers: [{ questionId: 'q1', optionIds: ['o1'] }] },
      commit: async () => {}
    })
    await expect(reply).resolves.toEqual({ action: 'accept', content: { q1: '1' } })
  })

  it('cancels elicitation/create instead of hanging when the lane drops request.open', async () => {
    const rig = await createQueuedMessageTestRig()
    disposals.push(() => rig.dispose())
    const sink = providerTimelineSink(rig.providerEvents())!
    const makeLane = (generation: string) =>
      new AcpStructuredLane({
        sink,
        sessionId: HOST_TEST_SESSION,
        agent: 'antigravity',
        agentName: 'Antigravity',
        generation,
        providerSessionId: SESSION,
        dialect: ANTIGRAVITY_ACP_DIALECT,
        logger: createStructuredAgentSessionLogger(),
        onInputAccepted: () => {},
        onFailed: () => {}
      })

    const disposedLane = makeLane('gen-disposed')
    disposedLane.dispose()
    const disposedPrompts = new AcpStructuredPrompts(
      () => disposedLane,
      () => true
    )
    await expect(
      disposedPrompts.handle('elicitation/create', questionParams(), {
        id: '1',
        signal: new AbortController().signal
      })
    ).resolves.toEqual({ action: 'cancel' })
    expect(disposedPrompts.size).toBe(0)

    const endedLane = makeLane('gen-ended')
    disposals.push(async () => endedLane.dispose())
    endedLane.apply([
      {
        type: 'session.ended',
        verdict: { state: 'interrupted', completedAt: 1000 }
      }
    ])
    const endedPrompts = new AcpStructuredPrompts(
      () => endedLane,
      () => true
    )
    await expect(
      endedPrompts.handle('elicitation/create', questionParams(), {
        id: '2',
        signal: new AbortController().signal
      })
    ).resolves.toEqual({ action: 'cancel' })
    expect(endedPrompts.size).toBe(0)
  })

  it('keeps a kept agent replayed elicitation/create open and answerable when the journal already holds it pending', async () => {
    const rig = await createQueuedMessageTestRig()
    disposals.push(() => rig.dispose())
    const sink = providerTimelineSink(rig.providerEvents())!
    const makeLane = (generation: string) =>
      new AcpStructuredLane({
        sink,
        sessionId: HOST_TEST_SESSION,
        agent: 'antigravity',
        agentName: 'Antigravity',
        generation,
        requestGeneration: 'relay:r1',
        providerSessionId: SESSION,
        dialect: ANTIGRAVITY_ACP_DIALECT,
        logger: createStructuredAgentSessionLogger(),
        onInputAccepted: () => {},
        onFailed: () => {}
      })

    const firstLane = makeLane('gen-first')
    const firstPrompts = new AcpStructuredPrompts(
      () => firstLane,
      () => true
    )
    void firstPrompts.handle('elicitation/create', questionParams(), {
      id: '1',
      signal: new AbortController().signal
    })
    await sink.written?.()
    firstPrompts.clear()
    firstLane.dispose()

    const reattachedLane = makeLane('gen-reattached')
    disposals.push(async () => reattachedLane.dispose())
    const reattachedPrompts = new AcpStructuredPrompts(
      () => reattachedLane,
      () => true
    )
    const replayed = reattachedPrompts.handle('elicitation/create', questionParams(), {
      id: '1',
      signal: new AbortController().signal
    })
    await sink.written?.()
    expect(reattachedPrompts.size).toBe(1)

    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    const question = history.ok
      ? history.page.items.find((item) => item.body.kind === 'question')
      : undefined
    expect(question?.body).toMatchObject({ kind: 'question', resolution: { state: 'pending' } })

    await reattachedPrompts.answer({
      itemId: question!.itemId,
      response: { kind: 'answers', answers: [{ questionId: 'q1', optionIds: ['o1'] }] },
      commit: async () => {}
    })
    await expect(replayed).resolves.toEqual({ action: 'accept', content: { q1: '1' } })
  })
})
