import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type {
  AcpStructuredConnection,
  KeptAcpAdoptedPrompt
} from '../../process/acp-structured-connection'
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

async function carryReplayMessageId(options: {
  promptReplayedWhole: boolean
  earlierPrompts?: KeptAcpAdoptedPrompt[]
  steerIds?: string[]
}): Promise<string> {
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
    dialect: ANTIGRAVITY_ACP_DIALECT,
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
    kept: {
      agentExited: true,
      owesPrompt: true,
      replayKey: REPLAY_KEY,
      promptReplayedWhole: options.promptReplayedWhole,
      ...(options.earlierPrompts ? { earlierPrompts: () => options.earlierPrompts! } : {}),
      earlierPrompt: () => new Promise(() => undefined),
      openWork: () => [],
      releaseOutput: () => {}
    }
  } as unknown as AcpStructuredConnection

  const turns = new AcpStructuredTurns({
    connection,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    lane,
    agentName: 'Antigravity',
    dialect: ANTIGRAVITY_ACP_DIALECT,
    now: () => ++clock,
    settle: () => {},
    sessionLost: (error) => {
      throw error
    }
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child double for carryOnKeptAcpAgent.
  const child = {
    sessionId: 'sess-1',
    closed: false,
    journalClosed: null,
    permission: 'own',
    connection,
    spec: { agent: 'antigravity', dialect: ANTIGRAVITY_ACP_DIALECT },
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
          turnId: `p:${PROVIDER_SESSION_ID}:${encodeURIComponent('prompt:m1')}`,
          unansweredSendId: null,
          unansweredSendIds: ['m1', ...(options.steerIds ?? [])],
          sentAt: null
        })
      },
      new AbortController().signal
    )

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
})
