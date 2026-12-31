import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { StructuredAgentSessionTransitionStep } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-transition'
import { AcpStructuredTurns } from './acp-structured-turns'
import type { AcpDispatchSettlement, AcpTurnSend } from './acp-turn-dispatch-contract'

const PROVIDER_SESSION_ID = 'acp-sess-1'
const disposals: (() => void)[] = []

export function disposeAgyHarnesses(): void {
  for (const dispose of disposals.splice(0)) {
    dispose()
  }
}

/** agy as observed: a prompt that overlaps a running one has the running one answered at once, and
 *  the step in flight goes on streaming. `answersEarlier: false` leaves every answer to the test. */
export async function createAgyHarness({
  answersEarlier = true,
  dialect = ANTIGRAVITY_ACP_DIALECT
}: { answersEarlier?: boolean; dialect?: AcpDialect } = {}) {
  const agent = new AcpScriptedAgent()
  const prompts: FakeFrame[] = []
  agent.on('initialize', (frame) =>
    agent.reply(frame, { protocolVersion: 1, agentCapabilities: {} })
  )
  agent.on('session/new', (frame) => agent.reply(frame, { sessionId: PROVIDER_SESSION_ID }))
  let cancels = 0
  agent.on('session/cancel', () => {
    cancels += 1
  })
  agent.on('session/prompt', (frame) => {
    prompts.push(frame)
    if (answersEarlier && prompts.length > 1) {
      agent.reply(prompts.at(-2)!, { stopReason: 'end_turn' })
    }
  })
  const child = new FakeAcpChild(
    { command: 'agy', args: ['acp'], cwd: '/tmp' },
    { concurrentPrompts: true },
    agent
  )
  await child.start({ cwd: '/tmp', mcpServers: [] })

  const steps: StructuredAgentSessionTransitionStep[] = []
  const settlements: AcpDispatchSettlement[] = []
  let clock = 1_000
  let turns!: AcpStructuredTurns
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
    providerSessionId: PROVIDER_SESSION_ID,
    dialect,
    logger: createStructuredAgentSessionLogger(),
    now: () => ++clock,
    onInputAccepted: (clientMessageId) => turns.accept(clientMessageId),
    onFailed: (reason) => {
      throw new Error(`lane failed unexpectedly: ${reason}`)
    }
  })
  child.subscribe((event) => lane.apply(lane.translator.sessionEvent(event, ++clock)))
  turns = new AcpStructuredTurns({
    connection: child,
    withdrawRequests: () => {},
    withdrawPromptRequests: () => {},
    lane,
    agentName: 'Antigravity',
    dialect,
    now: () => ++clock,
    settle: (settlement) => settlements.push(settlement),
    sessionLost: (error) => {
      throw error
    }
  })
  disposals.push(() => {
    turns.end('test over')
    lane.dispose()
    agent.close()
  })

  const update = (body: Record<string, unknown>): void =>
    agent.notify('session/update', {
      sessionId: PROVIDER_SESSION_ID,
      update: body
    })
  const chunk = (sessionUpdate: string, text: string): void =>
    update({ sessionUpdate, content: { type: 'text', text } })
  return {
    agent,
    turns,
    prompts,
    settlements,
    cancels: () => cancels,
    /** Each settled message: the turn it joined, or how it settled. */
    settled: () =>
      Object.fromEntries(
        settlements.map((settlement) => [
          settlement.clientMessageId,
          'state' in settlement
            ? settlement.state
            : settlement.notAnswered
              ? `not answered (${settlement.notAnswered})`
              : settlement.answeredInTurn
                ? `in ${decodeURIComponent(JSON.stringify(settlement.answeredInTurn.turn)).match(/prompt:(m\d)/)?.[1]}`
                : 'sent'
        ])
      ),
    send: (clientMessageId: string, text: string, extra?: Partial<AcpTurnSend>) =>
      turns.dispatch(
        {
          clientMessageId,
          prompt: [{ type: 'text', text }],
          requestedAt: ++clock,
          ...extra
        },
        'steer'
      ),
    reply: (text: string) => chunk('agent_message_chunk', text),
    /** A chunk of the agent's message `messageId`, which keeps the turn it first joined. */
    replyAs: (messageId: string, text: string) =>
      update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }),
    thought: (text: string) => chunk('agent_thought_chunk', text),
    usage: () => update({ sessionUpdate: 'usage_update', used: 1_000, size: 1_048_576 }),
    toolCall: (toolCallId = 'call-1') =>
      update({ sessionUpdate: 'tool_call', toolCallId, title: 'ls', status: 'pending' }),
    toolDone: (toolCallId = 'call-1') =>
      update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' }),
    /** A card the agent opens for this session, as the translator reports it. */
    request: (method: string, params: Record<string, unknown>) =>
      lane.translator.request(method, { sessionId: PROVIDER_SESSION_ID, ...params }, ++clock),
    notify: (params: Record<string, unknown>, text: string) =>
      lane.apply(
        lane.translator.notification(
          'session/update',
          {
            sessionId: PROVIDER_SESSION_ID,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text }
            },
            ...params
          },
          ++clock
        )
      ),
    endedTurns: () =>
      steps.flatMap((step) =>
        step.kind === 'settlement' &&
        step.resolution.kind === 'timeline-settlement' &&
        step.resolution.ending &&
        step.resolution.ending.turns !== 'running'
          ? step.resolution.ending.turns.map(
              (turn) => decodeURIComponent(JSON.stringify(turn)).match(/prompt:(m\d)/)?.[1]
            )
          : []
      ),
    failedEndings: () =>
      steps.filter(
        (step) =>
          step.kind === 'settlement' &&
          step.resolution.kind === 'timeline-settlement' &&
          step.resolution.ending !== undefined &&
          'outcome' in step.resolution.ending.end &&
          step.resolution.ending.end.outcome === 'failure'
      ).length,
    /** Each assistant message's latest text, in first-written order, with its turn. */
    replies: () => {
      lane.flush()
      const rows = new Map<string, { text: string; turn: string }>()
      for (const step of steps) {
        if (
          step.kind !== 'item' ||
          step.resolution.kind !== 'text-snapshot' ||
          step.resolution.body.role !== 'assistant'
        ) {
          continue
        }
        const scope = step.options.turnScope
        // The turn key nests the prompt id, so it is encoded twice.
        const turn =
          scope.kind === 'turn' ? decodeURIComponent(decodeURIComponent(scope.turnItemId)) : ''
        rows.set(JSON.stringify(step.resolution.identity), {
          text: step.resolution.body.blocks
            .flatMap((block) => (block.type === 'text' ? [block.text] : []))
            .join(''),
          turn: turn.split('prompt:').at(-1) ?? ''
        })
      }
      return [...rows.values()]
    }
  }
}
