import { describe, expect, it } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp-dialects/antigravity-dialect'
import { OPENCODE_ACP_DIALECT } from '../../acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { AcpKeptSession } from '../../process/acp-kept-session'
import { AcpRelayTurns } from '../../process/acp-relay-turns'
import type {
  AcpKeptSessionLike,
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

function createKeptCarryHarness(options: {
  dialect?: AcpDialect
  agent?: string
  promptReplayedWhole?: boolean
  earlierPrompts?: KeptAcpAdoptedPrompt[]
  kept?: AcpStructuredConnection['kept']
  keptOverrides?: Partial<AcpKeptSessionLike>
}) {
  const dialect = options.dialect ?? ANTIGRAVITY_ACP_DIALECT
  const agent = options.agent ?? 'antigravity'
  const steps: StructuredAgentSessionTransitionStep[] = []
  const evidence: AgentChildWorkEvidence[] = []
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
    agent,
    agentName: agent,
    generation: 'gen-1',
    requestGeneration: 'relay-1',
    providerSessionId: PROVIDER_SESSION_ID,
    dialect,
    logger: createStructuredAgentSessionLogger(),
    now: () => ++clock,
    onInputAccepted: () => {},
    onChildWorkEvidence: (batch) => evidence.push(...batch),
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
      owesPrompt: true,
      replayKey: REPLAY_KEY,
      promptReplayedWhole: options.promptReplayedWhole ?? false,
      ...(options.earlierPrompts ? { earlierPrompts: () => options.earlierPrompts! } : {}),
      earlierPrompt: () => new Promise(() => undefined),
      openWork: () => [],
      replaySettled: () => Promise.resolve(),
      replayAcked: () => false,
      releaseOutput: () => {},
      ...options.keptOverrides
    }
  } as unknown as AcpStructuredConnection

  const turns = new AcpStructuredTurns({
    connection,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    lane,
    agentName: agent,
    dialect,
    now: () => ++clock,
    settle: () => {},
    sessionLost: (error) => {
      throw error
    }
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal child double for carryOnKeptAcpAgent.
  const child = {
    sessionId: 'sess-1',
    ended: false,
    closed: false,
    journalClosed: null,
    permission: 'own',
    connection,
    spec: { agent, dialect },
    lane,
    turns
  } as unknown as AcpStructuredChild

  return {
    child,
    lane,
    turns,
    steps,
    evidence,
    nextClock: () => ++clock,
    dispose: () => {
      turns.end('test over')
      lane.dispose()
    }
  }
}

async function carryReplayMessageId(options: {
  promptReplayedWhole?: boolean
  earlierPrompts?: KeptAcpAdoptedPrompt[]
  kept?: AcpStructuredConnection['kept']
  steerIds?: string[]
}): Promise<string> {
  const harness = createKeptCarryHarness({
    promptReplayedWhole: options.promptReplayedWhole,
    earlierPrompts: options.earlierPrompts,
    kept: options.kept ?? undefined
  })

  try {
    await carryOnKeptAcpAgent(
      'opened',
      harness.child,
      {
        spec: harness.child.spec,
        keptWork: async () => ({
          turnId: `p:${PROVIDER_SESSION_ID}:${encodeURIComponent('prompt:m1')}`,
          unansweredSendId: null,
          unansweredSendIds: ['m1', ...(options.steerIds ?? [])],
          sentAt: null
        })
      },
      new AbortController().signal
    )

    harness.lane.apply(
      harness.lane.translator.notification(
        'session/update',
        {
          sessionId: PROVIDER_SESSION_ID,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Replayed chunk.' }
          }
        },
        harness.nextClock()
      )
    )
    harness.lane.flush()

    const step = harness.steps.find(
      (entry) => entry.kind === 'item' && entry.resolution.kind === 'text-snapshot'
    )
    if (step?.kind !== 'item' || step.resolution.kind !== 'text-snapshot') {
      throw new Error('Expected a replayed assistant text snapshot')
    }
    return step.resolution.identity.provider === 'legacy'
      ? decodeURIComponent(step.resolution.identity.recordId)
      : ''
  } finally {
    harness.dispose()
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

describe('carryOnKeptAcpAgent post-replay endedWork settlement', () => {
  it('settles truncated endedWork subagents after replayAcked while keeping open and restarted subagents live', async () => {
    const replay = Promise.withResolvers<void>()
    let acked = false
    const harness = createKeptCarryHarness({
      agent: 'opencode',
      dialect: OPENCODE_ACP_DIALECT,
      keptOverrides: {
        agentExited: false,
        owesPrompt: false,
        openWork: (group, ended = false) => {
          if (group !== 'subagent') {
            return []
          }
          return ended ? ['sub_truncated', 'sub_restarted', 'sub_created'] : ['sub_open']
        },
        replaySettled: () => replay.promise,
        replayAcked: () => acked
      }
    })

    try {
      await carryOnKeptAcpAgent(
        'opened',
        harness.child,
        {
          spec: harness.child.spec,
          keptWork: async () => ({ turnId: null, unansweredSendId: null })
        },
        new AbortController().signal
      )

      expect(harness.lane.translator.subagents.openIds).toEqual([
        'sub_open',
        'sub_truncated',
        'sub_restarted',
        'sub_created'
      ])

      // Replay delivers a restart for sub_restarted and created for sub_created while sub_truncated's end frame was cut.
      harness.lane.apply(
        harness.lane.translator.notification(
          'opencode/session/child_update',
          {
            rootSessionId: PROVIDER_SESSION_ID,
            childSessionId: 'sub_restarted',
            parentSessionId: PROVIDER_SESSION_ID,
            type: 'status',
            status: 'running'
          },
          harness.nextClock()
        )
      )
      harness.lane.apply(
        harness.lane.translator.notification(
          'opencode/session/child_update',
          {
            rootSessionId: PROVIDER_SESSION_ID,
            childSessionId: 'sub_created',
            parentSessionId: PROVIDER_SESSION_ID,
            type: 'status',
            status: 'created'
          },
          harness.nextClock()
        )
      )

      acked = true
      replay.resolve()
      await Promise.resolve()
      await Promise.resolve()

      const ended = harness.evidence.filter((edge) => edge.type === 'ended')
      expect(ended).toEqual([
        expect.objectContaining({
          type: 'ended',
          outcome: 'unknown',
          handle: expect.objectContaining({ id: 'sub_truncated' })
        })
      ])
      expect(harness.lane.translator.subagents.isEnded('sub_truncated')).toBe(true)
      expect(harness.lane.translator.subagents.openIds).toEqual([
        'sub_open',
        'sub_restarted',
        'sub_created'
      ])
      expect(harness.lane.translator.children.started('sub_restarted')).toBe(true)
    } finally {
      harness.dispose()
    }
  })

  it('leaves truncated endedWork subagents untouched when replaySettled finishes without replayAcked', async () => {
    const replay = Promise.withResolvers<void>()
    const harness = createKeptCarryHarness({
      agent: 'opencode',
      dialect: OPENCODE_ACP_DIALECT,
      keptOverrides: {
        agentExited: false,
        owesPrompt: false,
        openWork: (group, ended = false) =>
          group === 'subagent' && ended ? ['sub_truncated'] : [],
        replaySettled: () => replay.promise,
        replayAcked: () => false
      }
    })

    try {
      await carryOnKeptAcpAgent(
        'opened',
        harness.child,
        {
          spec: harness.child.spec,
          keptWork: async () => ({ turnId: null, unansweredSendId: null })
        },
        new AbortController().signal
      )

      replay.resolve()
      await Promise.resolve()
      await Promise.resolve()

      expect(harness.evidence.filter((edge) => edge.type === 'ended')).toEqual([])
      expect(harness.lane.translator.subagents.isEnded('sub_truncated')).toBe(false)
      expect(harness.lane.translator.subagents.openIds).toEqual(['sub_truncated'])
    } finally {
      harness.dispose()
    }
  })
})
