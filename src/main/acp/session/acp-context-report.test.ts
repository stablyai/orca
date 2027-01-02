import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { GENERIC_ACP_DIALECT } from '../acp-dialects/acp-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { buildCustomAcpLaunchSpec } from '../launch/custom-acp-launch-spec'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { AcpAgentConnection } from '../process/acp-agent-connection'
import { AcpRelayTurns } from '../process/acp-relay-turns'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { routeAcpSessionEvent } from '../timeline/acp-session-event-routing'
import { AcpStructuredTurns } from '../turns/acp-structured-turns'
import { carryOnKeptAcpAgent } from './start/acp-kept-turn'
import type { ProviderRelayAttachResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import type {
  ProviderRelayChannel,
  ProviderRelaySink
} from '../../provider-relay/provider-relay-channel'
import { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { relayedManagedProcess } from '../../provider-relay/relayed-managed-process'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionTransitionStep } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from './testing/acp-scripted-run.test-fixture'

afterEach(removeScriptedAcpRunFolders)

const Prompt = z.object({ prompt: z.array(z.object({ text: z.string() })) })

const SAMPLE_REPORT = [
  'Context window: 1000 tokens (30% used)',
  '  Messages         [███░░░░░░░] 30% 300 tokens',
  '  Auto-compact buf [█░░░░░░░░░] 10% 100 tokens',
  '  Free             [██████░░░░] 60% 600 tokens'
].join('\n')

const LIVE_REPORT = [
  'Context window: 524288 tokens (2% used)',
  '  System prompt    [░░░░░░░░░░░░░░░░░░░░░░░░] 1%  2930 tokens',
  '  Instruction files [░░░░░░░░░░░░░░░░░░░░░░░░] 0%  353 tokens',
  '  Messages         [░░░░░░░░░░░░░░░░░░░░░░░░] 0%  983 tokens',
  '  Auto-compact buf [████░░░░░░░░░░░░░░░░░░░░] 15%  78643 tokens',
  '  Free             [████████████████████░░░░] 83%  441379 tokens',
  'Snapcompact: inactive (model has no image input)'
].join('\n')

const MANUAL_REPORT = [
  'Context window: 2000 tokens (40% used)',
  '  Messages         [████░░░░░░] 40% 800 tokens',
  '  Free             [██████░░░░] 60% 1200 tokens'
].join('\n')

const CUSTOM_SPEC = buildCustomAcpLaunchSpec({
  id: 'custom-context',
  name: 'Custom Context Agent',
  command: 'agent',
  args: ['acp'],
  env: {}
})

const line = (message: Record<string, unknown>): string =>
  JSON.stringify({ jsonrpc: '2.0', ...message })

const chunkLine = (text: string, messageId: string): string =>
  line({
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: {
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text }
      }
    }
  })

const commandsLine = (availableCommands: readonly Record<string, unknown>[]): string =>
  line({
    method: 'session/update',
    params: {
      sessionId: 's1',
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands
      }
    }
  })

function assistantTexts(steps: readonly StructuredAgentSessionTransitionStep[]): string[] {
  const byId = new Map<string, string>()
  for (const step of steps) {
    if (step.kind !== 'item') {
      continue
    }
    const { resolution } = step
    if (
      'identity' in resolution &&
      'body' in resolution &&
      resolution.body.kind === 'message' &&
      resolution.body.role === 'assistant'
    ) {
      const text = resolution.body.blocks
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
      byId.set(JSON.stringify(resolution.identity), text)
    }
  }
  return [...byId.values()]
}

async function openKeptContextSession(input: {
  replayLines?: readonly { seq: number; raw: string }[]
  replayThroughSeq: number
  truncatedThrough?: number
  outstanding?: ProviderRelayAttachResult['outstanding']
  savedPrompt?: { clientMessageId: string; text: string }
  pauseBeforeRelease?: boolean
}) {
  let sink: ProviderRelaySink | null = null
  const writes: string[] = []
  const policy = () => ({ idleStopMs: null, markers: [] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RelayedProviderChild uses only these channel members.
  const channel = {
    bind: (_relayId: string, bound: ProviderRelaySink) => {
      sink = bound
      return () => {}
    },
    attach: async (): Promise<ProviderRelayAttachResult> => {
      sink?.line('relayInitialize', 0, line({ id: 1, result: { protocolVersion: 1 } }))
      sink?.line('relayKept', 2, line({ id: 2, result: { sessionId: 's1', configOptions: [] } }))
      sink?.line(
        'relayKept',
        3,
        commandsLine([
          {
            name: 'context',
            description: 'Show context usage',
            _meta: { 'orca/context-report': 'omp-v1' }
          }
        ])
      )
      for (const entry of input.replayLines ?? []) {
        sink?.line('relayData', entry.seq, entry.raw)
      }
      return {
        replayThroughSeq: input.replayThroughSeq,
        ...(input.truncatedThrough !== undefined
          ? { truncatedThrough: input.truncatedThrough }
          : {}),
        pending: [],
        maxClientRequestId: 4,
        initializeResultSent: true,
        stderrTail: '',
        exit: null,
        ...(input.outstanding ? { outstanding: input.outstanding } : {}),
        kept: [
          { seq: 2, name: 'a:session/new' },
          { seq: 3, name: 'l:"sessionUpdate":"available_commands_update"' }
        ]
      }
    },
    write: async (_relayId: string, data: string) => {
      writes.push(data)
      return {}
    },
    ack: async () => ({}),
    scheduleAck: () => () => {},
    close: async () => {
      sink?.exit({ code: 0, signal: null })
      return {}
    },
    detach: async () => ({})
  } as unknown as ProviderRelayChannel

  const child = new RelayedProviderChild({
    channel,
    relayId: 'r-context',
    pid: 99,
    policy,
    passWhileHeld: () => false
  })
  await child.start(3)

  const connection = new AcpAgentConnection(
    { command: 'agent', args: [], cwd: '/tmp' },
    {
      relayed: {
        child,
        managed: relayedManagedProcess(child),
        turns: new AcpRelayTurns(),
        reattached: true
      }
    }
  )

  const steps: StructuredAgentSessionTransitionStep[] = []
  const events = {
    publish: () => {},
    setActivity: () => {},
    tryAppendTransition: (transition: {
      steps: readonly StructuredAgentSessionTransitionStep[]
    }) => {
      steps.push(...transition.steps)
      return { accepted: true as const }
    },
    ...(input.savedPrompt
      ? {
          journalHistory: () => ({
            readInOrder: async () => ({
              body: {
                kind: 'message' as const,
                role: 'user' as const,
                blocks: [{ type: 'text' as const, text: input.savedPrompt!.text }]
              }
            })
          })
        }
      : {})
  }

  const options = new AcpStructuredOptions(GENERIC_ACP_DIALECT)
  const lane = new AcpStructuredLane({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: providerTimelineSink reads only publish, setActivity, and tryAppendTransition.
    sink: providerTimelineSink(events as never)!,
    sessionId: 'chat-1',
    agent: CUSTOM_SPEC.agent,
    agentName: 'Custom Context Agent',
    generation: 'g1',
    providerSessionId: 's1',
    dialect: GENERIC_ACP_DIALECT,
    logger: createStructuredAgentSessionLogger(),
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  const turns = new AcpStructuredTurns({
    connection,
    lane,
    agentName: 'Custom Context Agent',
    dialect: GENERIC_ACP_DIALECT,
    agentKept: true,
    now: () => 10,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    settle: () => {},
    sessionLost: () => {}
  })

  connection.subscribe((event) => {
    routeAcpSessionEvent(
      {
        lane,
        options,
        permissionModes: undefined,
        connection,
        turns
      },
      event,
      10,
      false
    )
  })

  await connection.initialize()
  await connection.start({ cwd: '/tmp', mcpServers: [] })

  if (input.pauseBeforeRelease) {
    connection.pauseReading()
  }

  const controller = new AbortController()
  await carryOnKeptAcpAgent(
    {},
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: carryOnKeptAcpAgent reads only these fields on the child.
    {
      sessionId: 'chat-1',
      spec: CUSTOM_SPEC,
      permission: 'own',
      connection,
      lane,
      turns,
      options,
      events,
      closeRequested: false,
      failureClose: null,
      journalClosed: null,
      ended: false
    } as never,
    {
      spec: CUSTOM_SPEC,
      ...(input.savedPrompt
        ? {
            keptWork: async () => ({
              turnId: null,
              unansweredSendId: input.savedPrompt!.clientMessageId,
              unansweredSendIds: [input.savedPrompt!.clientMessageId]
            })
          }
        : {})
    },
    controller.signal
  )

  return {
    connection,
    turns,
    steps,
    writes,
    emitLive: (seq: number, raw: string) => {
      sink?.line('relayData', seq, raw)
    },
    close: async () => {
      turns.end('test cleanup')
      lane.dispose()
      await connection.close()
    }
  }
}

describe('ACP hidden context report routing', () => {
  it('delivers ordinary live replies formatted like a context report while still hiding silent probes', async () => {
    const { agent, session, steps } = await acquireScriptedAcpRun({
      toolFree: false,
      spec: CUSTOM_SPEC
    })
    const update = (fields: Record<string, unknown>) =>
      agent.notify('session/update', { sessionId: 'agent-1', update: fields })
    const prompts = () => agent.frames.filter(({ method }) => method === 'session/prompt')

    update({
      sessionUpdate: 'available_commands_update',
      availableCommands: [
        {
          name: 'context',
          description: 'Show context usage',
          _meta: { 'orca/context-report': 'omp-v1' }
        }
      ]
    })
    await tick()

    session.turns!.dispatch(
      {
        clientMessageId: 'turn-1',
        prompt: [{ type: 'text', text: 'Show me an example OMP context report' }],
        requestedAt: 1
      },
      'steer'
    )
    await tick()
    update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm1',
      content: { type: 'text', text: SAMPLE_REPORT }
    })
    agent.reply(prompts()[0]!, { stopReason: 'end_turn' })
    await tick()

    // Turn 1's ordinary reply must reach the journal intact, and the silent /context probe runs after it.
    expect(assistantTexts(steps)).toEqual([SAMPLE_REPORT])
    expect(Prompt.parse(prompts()[1]?.params).prompt[0]?.text).toBe('/context')

    update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm2',
      content: { type: 'text', text: LIVE_REPORT }
    })
    agent.reply(prompts()[1]!, { stopReason: 'end_turn' })
    await tick()

    // The silent probe's reply is withheld from transcript text and recorded as context usage.
    expect(assistantTexts(steps)).toEqual([SAMPLE_REPORT])
    const afterProbe = JSON.stringify(steps)
    expect(afterProbe).toContain('"usedTokens":4266')
    expect(afterProbe).toContain('"windowTokens":524288')

    session.turns!.dispatch(
      {
        clientMessageId: 'turn-2',
        prompt: [{ type: 'text', text: 'Show that example again' }],
        requestedAt: 2
      },
      'steer'
    )
    await tick()
    update({
      sessionUpdate: 'agent_message_chunk',
      messageId: 'm3',
      content: { type: 'text', text: MANUAL_REPORT }
    })
    agent.reply(prompts()[2]!, { stopReason: 'end_turn' })
    await tick()

    expect(assistantTexts(steps)).toEqual([SAMPLE_REPORT, MANUAL_REPORT])
  })

  it('hides an unsolicited report replayed by a kept agent even under backpressure, then delivers live report-shaped replies', async () => {
    const kept = await openKeptContextSession({
      replayLines: [
        { seq: 4, raw: chunkLine(LIVE_REPORT, 'm-auto') },
        { seq: 5, raw: line({ id: 3, result: { stopReason: 'end_turn' } }) }
      ],
      replayThroughSeq: 5,
      outstanding: [{ id: 3, method: 'session/prompt', answered: true }],
      pauseBeforeRelease: true
    })
    try {
      // Live line arrives while stdout is still paused behind the replayed lines.
      kept.emitLive(6, chunkLine(SAMPLE_REPORT, 'm-live'))
      kept.connection.resumeReading()
      await tick()

      expect(assistantTexts(kept.steps)).toEqual([SAMPLE_REPORT])
    } finally {
      await kept.close()
    }
  })

  it('hides an earlier owed kept-agent report even if the user immediately sends a live /context or ordinary prompt behind it', async () => {
    const kept = await openKeptContextSession({
      replayThroughSeq: 3,
      outstanding: [{ id: 3, method: 'session/prompt' }]
    })
    try {
      // User immediately types a live /context while the earlier app's hidden /context (id 3) is still owed.
      kept.turns.dispatch(
        {
          clientMessageId: 'live-ctx',
          prompt: [{ type: 'text', text: '/context' }],
          requestedAt: 10
        },
        'steer'
      )
      await tick()

      // Earlier app's owed hidden /context finishes first: must stay hidden despite active live /context.
      kept.emitLive(4, chunkLine(LIVE_REPORT, 'm-auto'))
      kept.emitLive(5, line({ id: 3, result: { stopReason: 'end_turn' } }))
      // Then the agent answers this app's live /context (id 5): must be delivered.
      kept.emitLive(6, chunkLine(MANUAL_REPORT, 'm-manual'))
      kept.emitLive(7, line({ id: 5, result: { stopReason: 'end_turn' } }))
      await tick()

      expect(assistantTexts(kept.steps)).toEqual([MANUAL_REPORT])

      // Subsequent ordinary live turn formatted like a context report must also be delivered.
      kept.turns.dispatch(
        {
          clientMessageId: 'live-ordinary',
          prompt: [{ type: 'text', text: 'Give an example report' }],
          requestedAt: 11
        },
        'steer'
      )
      await tick()
      kept.emitLive(8, chunkLine(SAMPLE_REPORT, 'm-live'))
      kept.emitLive(9, line({ id: 6, result: { stopReason: 'end_turn' } }))
      await tick()

      expect(assistantTexts(kept.steps)).toEqual([MANUAL_REPORT, SAMPLE_REPORT])
    } finally {
      await kept.close()
    }
  })

  it('shows only the manual report for a restored /context turn through carryOnKeptAcpAgent, even if commands withdraw mid-replay', async () => {
    const kept = await openKeptContextSession({
      replayLines: [
        { seq: 4, raw: chunkLine(LIVE_REPORT, 'm-auto') },
        { seq: 5, raw: commandsLine([]) },
        { seq: 6, raw: chunkLine(MANUAL_REPORT, 'm-manual') },
        { seq: 7, raw: line({ id: 4, result: { stopReason: 'end_turn' } }) }
      ],
      replayThroughSeq: 7,
      outstanding: [{ id: 4, method: 'session/prompt' }],
      savedPrompt: { clientMessageId: 'restored-ctx', text: '/context' }
    })
    try {
      await tick()
      expect(assistantTexts(kept.steps)).toEqual([MANUAL_REPORT])

      // Re-advertise context report and send an ordinary live prompt: reply must not be hidden.
      kept.emitLive(
        8,
        commandsLine([
          {
            name: 'context',
            description: 'Show context usage',
            _meta: { 'orca/context-report': 'omp-v1' }
          }
        ])
      )
      kept.turns.dispatch(
        {
          clientMessageId: 'live-after-restore',
          prompt: [{ type: 'text', text: 'Show example report' }],
          requestedAt: 12
        },
        'steer'
      )
      await tick()
      kept.emitLive(9, chunkLine(SAMPLE_REPORT, 'm-live'))
      kept.emitLive(10, line({ id: 5, result: { stopReason: 'end_turn' } }))
      await tick()

      expect(assistantTexts(kept.steps)).toEqual([MANUAL_REPORT, SAMPLE_REPORT])
    } finally {
      await kept.close()
    }
  })

  it('does not keep suppressing live replies if a replay-answered earlier prompt was cut by spool truncation', async () => {
    const kept = await openKeptContextSession({
      replayThroughSeq: 5,
      truncatedThrough: 5,
      outstanding: [{ id: 3, method: 'session/prompt', answered: true }]
    })
    try {
      await tick()
      kept.emitLive(6, chunkLine(SAMPLE_REPORT, 'm-live'))
      await tick()

      expect(assistantTexts(kept.steps)).toEqual([SAMPLE_REPORT])
    } finally {
      await kept.close()
    }
  })
})
