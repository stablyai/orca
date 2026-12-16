import { expect, it } from 'vitest'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { selectStructuredAgentContextUsage } from '../../../shared/agent-session/conversation-context/structured-agent-session-context-usage'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { PiRpcTurns } from './rpc-turns'

const SMALL = { provider: 'openai-codex', id: 'small', contextWindow: 100_000 }
const LARGE = { provider: 'openai-codex', id: 'large', contextWindow: 200_000 }
const SAME_WINDOW = { provider: 'anthropic', id: 'other', contextWindow: 100_000 }
type Model = typeof SMALL

/** Let the idle check and Pi's replies run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

/** A chat against a Pi that reports usage for its current model, as `get_session_stats` does. */
function chat(opening?: Model) {
  const pi = { model: opening, tokens: 0 }
  let facts: AgentSessionContextUsage = {}
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: ({ steps }) => {
        for (const { resolution } of steps) {
          if (resolution.kind === 'turn-row' && resolution.write.contextUsage) {
            facts = { ...facts, ...resolution.write.contextUsage }
          }
        }
        return { accepted: true }
      }
    },
    sessionId: 'chat',
    agent: 'pi',
    generation: 'g',
    namespace: 'chat',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  let onIdle = () => {}
  const turns = new PiRpcTurns({
    lane,
    generation: 'g',
    send: async () => {},
    request: async (method) => {
      if (method === 'get_state') {
        return {
          model: pi.model,
          sessionFile: '/pi/s.jsonl',
          isStreaming: false,
          isCompacting: false
        }
      }
      return pi.model
        ? { contextUsage: { tokens: pi.tokens, contextWindow: pi.model.contextWindow } }
        : {}
    },
    settled: () => {},
    idle: () => onIdle(),
    showsIdleRow: () => false,
    failed: (error) => {
      throw error
    }
  })
  lane.apply(turns.context.setModel(opening, 0))
  return {
    pi,
    turns,
    onIdle: (run: () => void) => {
      onIdle = run
    },
    ring: () => selectStructuredAgentContextUsage([], facts),
    async turn(tokens: number) {
      turns.receive({ type: 'agent_start' })
      pi.tokens = tokens
      turns.receive({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: 'ok',
          stopReason: 'stop',
          usage: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 }
        }
      })
      turns.receive({ type: 'turn_end' })
      turns.receive({ type: 'agent_end' })
      turns.receive({ type: 'agent_settled' })
      await settle()
    }
  }
}

it('shows the first turn’s usage when Pi names its model only afterwards', async () => {
  const session = chat()
  session.pi.model = LARGE

  await session.turn(50_000)

  expect(session.ring()).toMatchObject({
    usedTokens: 50_000,
    windowTokens: 200_000,
    percentage: 25,
    estimated: false
  })
})

it('shows usage after a switch to a model with the same window', async () => {
  const session = chat(SMALL)
  await session.turn(20_000)
  session.pi.model = SAME_WINDOW

  await session.turn(50_000)

  expect(session.ring()).toMatchObject({ usedTokens: 50_000, windowTokens: 100_000 })
})

it('keeps a new run’s usage when an older report arrives after it', async () => {
  const session = chat(SMALL)
  session.pi.model = SAME_WINDOW
  session.onIdle(() =>
    queueMicrotask(() => {
      session.turns.receive({ type: 'agent_start' })
      session.turns.receive({
        type: 'message_update',
        message: {
          role: 'assistant',
          content: '',
          usage: { input: 60_000, output: 0, cacheRead: 0, cacheWrite: 0 }
        }
      })
    })
  )

  await session.turn(50_000)

  expect(session.ring()).toMatchObject({ usedTokens: 60_000, windowTokens: 100_000 })
})
