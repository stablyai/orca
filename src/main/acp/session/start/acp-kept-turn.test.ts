import { HERMES_ACP_DIALECT } from '../../acp-dialects/hermes-dialect'
import { describe, expect, it } from 'vitest'
import type { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { AcpKeptSession } from '../../process/acp-kept-session'
import { AcpRelayTurns } from '../../process/acp-relay-turns'
import type {
  AcpStructuredConnection,
  KeptAcpAdoptedPrompt
} from '../../process/acp-structured-connection'
import { AcpPendingCalls } from '../../transport/acp-pending-calls'
import { AcpStructuredTurns } from '../../turns/acp-structured-turns'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionTransitionStep } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import { carryOnKeptAcpAgent } from './acp-kept-turn'

const PROVIDER_SESSION_ID = 'acp-sess-1'
const REPLAY_KEY = 'relay-1:42'

function keptPrompt(whole: boolean): KeptAcpAdoptedPrompt {
  return {
    whole,
    answered: () => new Promise(() => undefined)
  }
}

function keptSessionWithPrompts(wholeFlags: readonly boolean[]): AcpKeptSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal relayed child stub for AcpKeptSession kept-state parsing.
  const child = {
    relayId: 'relay-1',
    attachedFrom: 42,
    exited: { code: 0, signal: null },
    initializeLine: null,
    kept: { at: () => [], drop: () => {} },
    releaseOutput: () => {},
    replayAcked: () => false,
    attachResult: {
      maxClientRequestId: wholeFlags.length + 1,
      kept: [{ seq: 1, name: `a:session/new:${PROVIDER_SESSION_ID}` }],
      outstanding: wholeFlags.map((whole, index) => ({
        id: index + 1,
        method: 'session/prompt',
        sessionId: PROVIDER_SESSION_ID,
        ...(index < wholeFlags.length - 1 ? { answered: true } : {}),
        ...(whole ? { replayedWhole: true } : {})
      }))
    }
  } as unknown as RelayedProviderChild
  return new AcpKeptSession(
    { child, turns: new AcpRelayTurns() },
    new AcpPendingCalls(() => undefined),
    () => {},
    { sessionId: PROVIDER_SESSION_ID }
  )
}

async function carryReplayMessageId(options: {
  guide?: boolean
  invalid?: 'missing' | 'truncated'
  earlyAck?: () => void
  promptReplayedWhole?: boolean
  earlierPrompts?: KeptAcpAdoptedPrompt[]
  kept?: AcpStructuredConnection['kept']
  steerIds?: string[]
}): Promise<string> {
  const dialect = options.guide ? HERMES_ACP_DIALECT : ANTIGRAVITY_ACP_DIALECT
  const primaryTurnId = `p:${PROVIDER_SESSION_ID}:${encodeURIComponent('prompt:m1')}`
  const steps: StructuredAgentSessionTransitionStep[] = []
  let clock = 1_000
  const lane = new AcpStructuredLane({
    sink: {
      tryAppendTransition: (transition) => {
        steps.push(...transition.steps)
        transition.onPublished?.()
        return { accepted: true }
      }
    },
    sessionId: 'sess-1',
    agent: 'antigravity',
    agentName: 'Antigravity',
    generation: 'gen-1',
    requestGeneration: 'relay-1',
    providerSessionId: PROVIDER_SESSION_ID,
    dialect,
    logger: createStructuredAgentSessionLogger(),
    now: () => ++clock,
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(`lane failed unexpectedly: ${reason}`)
    }
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal kept-connection double exercising carryOnKeptAcpAgent.
  const connection = {
    initialize: async () => ({ protocolVersion: 1, agentCapabilities: {} }),
    cancel: async () => {},
    kept: options.kept ?? {
      agentExited: true,
      ...(options.guide && {
        guidePair: {
          p: 1,
          g: 2,
          sessionId: PROVIDER_SESSION_ID,
          clientMessageId: 'm2',
          relayId: 'relay-1',
          from: 42,
          through: 48,
          pAnswerSeq: options.invalid === 'missing' ? undefined : 47,
          ...(options.earlyAck && { gAnswerSeq: 46 }),
          truncated: options.invalid === 'truncated' ? 44 : undefined
        },
        cutPrimary: () => {}
      }),
      owesPrompt: true,
      replayKey: REPLAY_KEY,
      promptReplayedWhole: options.promptReplayedWhole ?? false,
      ...(options.earlierPrompts ? { earlierPrompts: () => options.earlierPrompts! } : {}),
      earlierPrompt: () => new Promise(() => undefined),
      openWork: () => [],
      releaseOutput: options.earlyAck ?? (() => {})
    }
  } as unknown as AcpStructuredConnection

  const settled: string[] = []
  const turns = new AcpStructuredTurns({
    connection,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    lane,
    agentName: 'Antigravity',
    dialect,
    now: () => ++clock,
    settle: ({ clientMessageId }) => {
      settled.push(clientMessageId)
    },
    sessionLost: (error) => {
      throw error
    }
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child double for carryOnKeptAcpAgent.
  const child = {
    sessionId: 'sess-1',
    events: {
      journalHistory: () => ({
        readInOrder: async () => ({
          marker: {
            primaryTurnId,
            primaryClientMessageId: 'm1',
            providerSessionId: PROVIDER_SESSION_ID,
            relayId: 'relay-1',
            primaryRpcId: 1,
            guideRpcId: 2
          },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'guide' }] },
          submission: { dispatchState: 'pending' }
        })
      })
    },
    closed: false,
    journalClosed: null,
    permission: 'own',
    connection,
    spec: { agent: 'antigravity', dialect },
    lane,
    turns
  } as unknown as AcpStructuredChild

  try {
    await carryOnKeptAcpAgent(
      'opened',
      child,
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only agent and dialect are read by carryOnKeptAcpAgent.
        spec: child.spec as never,
        keptWork: async () => ({
          turnId: options.guide ? null : primaryTurnId,
          unansweredSendId: null,
          unansweredSendIds: ['m1', ...(options.steerIds ?? [])],
          sentAt: null
        })
      },
      new AbortController().signal
    )

    if (options.earlyAck) {
      lane.flush()
      expect(steps).toEqual([])
      expect(turns.running).toBe(false)
      expect(settled).toEqual(['m2'])
      return ''
    }
    lane.apply(
      lane.translator.notification(
        'session/update',
        {
          sessionId: PROVIDER_SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Replayed chunk.' }
          }
        },
        ++clock
      )
    )
    lane.flush()

    const step = steps.find(
      (entry) => entry.kind === 'item' && entry.resolution.kind === 'text-snapshot'
    )
    if (step?.kind !== 'item' || step.resolution.kind !== 'text-snapshot') {
      throw new Error('Expected a replayed assistant text snapshot')
    }
    return step.resolution.identity.provider === 'legacy'
      ? decodeURIComponent(step.resolution.identity.recordId)
      : ''
  } finally {
    turns.end('test over')
    lane.dispose()
  }
}

describe('carryOnKeptAcpAgent replay renumbering', () => {
  it('reads whole from the active prompt rather than kept.promptReplayedWhole', async () => {
    const partial = await carryReplayMessageId({
      promptReplayedWhole: true,
      earlierPrompts: [keptPrompt(false), keptPrompt(true)],
      steerIds: ['m2']
    })
    expect(partial).toContain(`carried:${REPLAY_KEY}`)

    const whole = await carryReplayMessageId({
      promptReplayedWhole: false,
      earlierPrompts: [keptPrompt(true), keptPrompt(false)],
      steerIds: ['m2']
    })
    expect(whole).not.toContain('carried:')
  })

  it('falls back to kept.promptReplayedWhole when earlierPrompts is unavailable', async () => {
    const partial = await carryReplayMessageId({ promptReplayedWhole: false })
    expect(partial).toContain(`carried:${REPLAY_KEY}`)

    const whole = await carryReplayMessageId({ promptReplayedWhole: true })
    expect(whole).not.toContain('carried:')
  })

  it('requires every kept prompt to be replayed whole for an unbound active send', async () => {
    const threeWithCut = keptSessionWithPrompts([false, true, true])
    expect(threeWithCut.promptReplayedWhole).toBe(false)
    const threeId = await carryReplayMessageId({
      kept: threeWithCut,
      steerIds: ['m2', 'm3', 'm4']
    })
    expect(threeId).toContain(`carried:${REPLAY_KEY}`)

    const fourWithCut = keptSessionWithPrompts([true, false, true, true])
    expect(fourWithCut.promptReplayedWhole).toBe(false)
    const fourId = await carryReplayMessageId({
      kept: fourWithCut,
      steerIds: ['m2', 'm3', 'm4', 'm5']
    })
    expect(fourId).toContain(`carried:${REPLAY_KEY}`)

    const none = keptSessionWithPrompts([])
    expect(none.promptReplayedWhole).toBe(false)
  })

  it('keeps live numbering when a single whole prompt is listed while a steer is off-wire', async () => {
    const wholeOnly = keptSessionWithPrompts([true])
    expect(wholeOnly.promptReplayedWhole).toBe(true)
    const messageId = await carryReplayMessageId({
      kept: wholeOnly,
      steerIds: ['m2']
    })
    expect(messageId).not.toContain('carried:')
  })
})

it.each([true, false])(
  'numbers a fallback from its own replay completeness (%s), independent of the primary cut',
  async (whole) => {
    const id = await carryReplayMessageId({
      guide: true,
      earlierPrompts: [
        { ...keptPrompt(!whole), id: 1 },
        { ...keptPrompt(whole), id: 2 }
      ]
    })
    expect(id).toContain('prompt:m2')
    expect(id).not.toContain('prompt:m1')
    expect(id.includes('carried:')).toBe(!whole)
  }
)

it.each(['missing', 'truncated'] as const)(
  'rejects a %s primary replay boundary before releasing output',
  async (invalid) => {
    await expect(
      carryReplayMessageId({
        guide: true,
        invalid,
        earlierPrompts: [{ ...keptPrompt(true), id: 2 }]
      })
    ).rejects.toThrow('Cannot prove guidance replay boundary')
  }
)

it('settles the exact retained guide reply before the committed primary cut even if older text was truncated', async () => {
  const reply = Promise.withResolvers<{ stopReason: 'end_turn' }>()
  await carryReplayMessageId({
    guide: true,
    invalid: 'truncated',
    earlyAck: () => reply.resolve({ stopReason: 'end_turn' }),
    earlierPrompts: [
      {
        id: 2,
        answered: (received) => {
          void reply.promise.then(received)
          return reply.promise
        }
      },
      {
        id: 1,
        answered: () => {
          throw new Error('Primary already settled')
        }
      }
    ]
  })
})
