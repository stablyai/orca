import { describe, expect, it } from 'vitest'
import type { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import { ANTIGRAVITY_ACP_DIALECT } from '../../acp-dialects/antigravity-dialect'
import { acpLaunchSpecFor } from '../../launch/acp-launch-registry'
import { AcpTimelineTranslator } from '../../timeline/acp-timeline-translator'
import { stopAcpChildren } from '../../turns/acp-structured-child-stop'
import { acpChildRelayOpenWork } from '../acp-child-relay-open-work'
import type { AcpStructuredSession } from '../acp-structured-session-contract'
import { carryKeptAcpBackgroundWork } from './acp-kept-background-work'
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

function keptSessionWithPrompts(
  wholeFlags: readonly boolean[],
  openWork?: Record<string, string[][]>
): AcpKeptSession {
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
      openWork,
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

it('keeps Stop available for a created-only OpenCode child after reconnect', async () => {
  const spec = acpLaunchSpecFor('opencode2')!
  const session = (kept?: AcpKeptSession) => {
    const translator = new AcpTimelineTranslator({
      sessionId: PROVIDER_SESSION_ID,
      dialect: spec.dialect
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the relay, translator and acknowledged session/close are needed.
    return {
      spec,
      fence: 1,
      childStops: { subagents: true, backgroundTasks: false },
      connection: { kept, closeSession: async () => ({}) },
      lane: { translator, apply: () => {} }
    } as unknown as AcpStructuredSession
  }
  const method = 'opencode/session/child_update'
  const report = (childSessionId: string, status: string) => ({
    rootSessionId: PROVIDER_SESSION_ID,
    parentSessionId: PROVIDER_SESSION_ID,
    childSessionId,
    type: 'status',
    status
  })
  const before = session()
  before.lane.translator.notification(method, report('waiting', 'created'), 1)
  before.lane.translator.notification(method, report('busy', 'running'), 2)
  const after = session(keptSessionWithPrompts([], acpChildRelayOpenWork(before)!))
  await carryKeptAcpBackgroundWork(after, spec.agent)
  expect(await stopAcpChildren(after, 1, ['waiting'])).toEqual({
    cancelled: false,
    stillRunning: true
  })
  expect(await stopAcpChildren(after, 1, ['busy'])).toEqual({ cancelled: true })
  after.lane.translator.notification(
    method,
    {
      rootSessionId: PROVIDER_SESSION_ID,
      parentSessionId: PROVIDER_SESSION_ID,
      childSessionId: 'waiting',
      type: 'update',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working' } }
    },
    3
  )
  expect(await stopAcpChildren(after, 1, ['waiting'])).toEqual({ cancelled: true })
})

async function carryReplayMessageId(options: {
  promptReplayedWhole?: boolean
  earlierPrompts?: KeptAcpAdoptedPrompt[]
  kept?: AcpStructuredConnection['kept']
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
    kept: options.kept ?? {
      agentExited: true,
      owesPrompt: true,
      replayKey: REPLAY_KEY,
      promptReplayedWhole: options.promptReplayedWhole ?? false,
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
