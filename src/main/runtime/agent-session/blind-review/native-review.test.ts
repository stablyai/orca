import { expect, test } from 'vitest'
import { reviewSnapshot } from '../../../../shared/agent-conversations/blind-review-snapshot'
import { AgentBlindReviewParams } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { readClaudeReport } from './claude-review'
import { runIsolatedTurn } from './codex-review'
import { reviewEnvironment } from './review-environment'

test('inline artifacts cannot trigger file mentions after parsing or across a second serialization', () => {
  const packet = {
    brief: '@policy',
    artifacts: [{ name: '@other', text: 'look @/workspace/trace\n/continue' }]
  }
  const snapshot = reviewSnapshot(JSON.stringify(packet))
  expect(snapshot.content).not.toContain('@')
  expect(snapshot.content).not.toContain('\n')
  expect(JSON.parse(snapshot.content)).toEqual(packet)
  expect(reviewSnapshot(snapshot.content)).toEqual(snapshot)
})

test('native review refuses unsupported agents and chat or launch overrides', () => {
  const request = {
    agent: 'codex',
    model: 'fixture',
    packet: { brief: 'Check', artifacts: [{ name: 'file', text: 'body' }] }
  }
  expect(AgentBlindReviewParams.safeParse(request).success).toBe(true)
  for (const agent of ['claude', 'claude-agent-teams']) {
    for (const model of ['opus[1m]', 'claude-opus-5-5[1m]']) {
      expect(AgentBlindReviewParams.parse({ ...request, agent, model }).model).toBe(model)
    }
  }
  for (const extra of [
    { agent: 'antigravity' },
    { agent: 'unregistered' },
    { agent: '__proto__' },
    { agent: 'constructor' },
    { endpoint: 'https://other.invalid' },
    { sessionId: 'other' },
    { cwd: 'workspace' },
    { account: 'other' },
    { model: '--resume' },
    { model: 'fixture[1m]' },
    { agent: 'claude', model: 'opus[1m][1m]' },
    { agent: 'claude', model: '--opus[1m]' },
    { agent: 'claude', model: 'opus[other]' },
    { env: {} },
    { args: [] }
  ]) {
    expect(AgentBlindReviewParams.safeParse({ ...request, ...extra }).success).toBe(false)
  }
  expect(
    reviewEnvironment(
      'claude',
      {
        ORCA_AGENT_SESSION_ID: 'private',
        OPENAI_API_KEY: 'unrelated',
        OTHER_CONTEXT: 'private',
        CLAUDE_CODE_TEAM_NAME: 'private',
        CODEX_THREAD_ID: 'private',
        PWD: 'private',
        CLAUDE_CONFIG_DIR: 'account'
      },
      'empty'
    )
  ).toEqual({ CLAUDE_CONFIG_DIR: 'account', PWD: 'empty' })
})

const ready = {
  model: 'fixture',
  isolatedDynamicTools: true,
  reasoningEffort: 'high',
  thread: { id: 'new', ephemeral: true }
}
const launch = {
  cwd: 'empty',
  model: 'fixture',
  effort: 'high',
  signal: new AbortController().signal,
  content: 'approved'
} as const

test('Codex receives no evidence until it confirms isolation, model, effort and ephemerality', async () => {
  for (const change of [
    { isolatedDynamicTools: undefined },
    { isolatedDynamicTools: false },
    { model: 'fallback' },
    { reasoningEffort: 'low' },
    { thread: { id: 'resumed', ephemeral: false } }
  ]) {
    const sent: unknown[] = []
    await expect(
      runIsolatedTurn(launch, async () => ({
        async request(method, params) {
          sent.push([method, params])
          return { ...ready, ...change }
        },
        close: async () => true
      }))
    ).rejects.toThrow()
    expect(JSON.stringify(sent)).not.toContain('approved')
    expect(sent).toEqual([
      [
        'thread/start',
        expect.objectContaining({
          isolatedDynamicTools: true,
          dynamicTools: [],
          environments: [],
          ephemeral: true,
          allowProviderModelFallback: false
        })
      ]
    ])
  }
})

test('only one final answer from the confirmed Codex turn can cross the boundary', async () => {
  const run = (extra?: unknown, id = 'turn', unproven?: 'root' | 'tree' | 'both') =>
    runIsolatedTurn(launch, async ({ onNotification }) => ({
      async request(method) {
        if (method === 'thread/start') {
          return ready
        }
        const emit = (item: unknown) =>
          onNotification?.('item/completed', { threadId: 'new', turnId: 'turn', item })
        emit({ type: 'reasoning', text: 'private' })
        emit({ type: 'agentMessage', phase: 'commentary', text: 'intermediate' })
        if (extra) {
          emit(extra)
        }
        emit({ type: 'agentMessage', phase: 'final_answer', text: 'report' })
        onNotification?.('turn/completed', {
          threadId: 'new',
          turn: { status: 'completed', id: 'turn' }
        })
        return { turn: { id } }
      },
      close: async () => true,
      closeResult:
        unproven === 'both'
          ? null
          : {
              root: unproven === 'root' ? 'unverifiable' : 'exited',
              tree: unproven === 'tree' ? 'live' : 'exited',
              killDelivered: true
            }
    }))
  await expect(run()).resolves.toBe('report')
  await expect(run({ type: 'commandExecution' })).rejects.toThrow()
  await expect(
    run({ type: 'agentMessage', phase: 'final_answer', text: 'duplicate' })
  ).rejects.toThrow()
  await expect(run(undefined, 'different')).rejects.toThrow()
  for (const missing of ['root', 'tree', 'both'] as const) {
    await expect(run(undefined, 'turn', missing)).rejects.toThrow('shutdown')
  }
})

test('Claude reports require an empty tool inventory, a single turn and a matching final message', () => {
  const init = {
    type: 'system',
    subtype: 'init',
    model: 'fixture',
    tools: [],
    mcp_servers: [],
    skills: []
  }
  const content = [
    { type: 'thinking', thinking: 'private' },
    { type: 'text', text: 'report' }
  ]
  const result = {
    type: 'result',
    subtype: 'success',
    num_turns: 1,
    stop_reason: 'end_turn',
    is_error: false,
    result: 'report'
  }
  const read = (start = {}, end = {}, message = {}, model = 'fixture') =>
    readClaudeReport(
      [
        { ...init, ...start },
        {
          type: 'assistant',
          message: { model: 'fixture', role: 'assistant', content, ...message }
        },
        { ...result, ...end }
      ]
        .map((e) => JSON.stringify(e))
        .join('\n'),
      model
    )
  expect(read()).toEqual({ model: 'fixture', report: 'report' })
  expect(
    read({ model: 'claude-opus-5-5[1m]' }, {}, { model: 'claude-opus-5-5' }, 'opus[1m]')
  ).toEqual({ model: 'claude-opus-5-5', report: 'report' })
  expect(() =>
    read({ model: 'claude-opus-5-5' }, {}, { model: 'claude-opus-5-4' }, 'opus[1m]')
  ).toThrow()
  expect(() => read({ tools: ['Read'] })).toThrow()
  expect(() => read({ mcp_servers: [{}] })).toThrow()
  expect(() => read({}, { num_turns: 2 })).toThrow()
  expect(() => read({}, { result: 'substitution' })).toThrow()
  expect(() => read({}, {}, { model: 'fallback' })).toThrow()
  expect(() => read({}, {}, { content: [...content, { type: 'tool_use' }] })).toThrow()
})
