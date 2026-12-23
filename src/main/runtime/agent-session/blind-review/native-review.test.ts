import { expect, test } from 'vitest'
import { reviewSnapshot } from '../../../../shared/agent-conversations/blind-review-snapshot'
import { AgentBlindReviewParams } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { createStructuredAgentEnvironmentResolvers } from '../environment/structured-agent-shell-environment'
import type { StructuredAgentModelCatalogDeps } from '../installation/structured-agent-runtime-registration-types'
import { readClaudeReport, resolveClaudeReviewProgram } from './claude-review'
import { resolveCodexReviewProgram, runIsolatedTurn } from './codex-review'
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

test('native reviews use only the selected login and explicit agent connection settings', async () => {
  const shell = {
    LANG: 'en_US.UTF-8',
    ANTHROPIC_API_KEY: 'ambient',
    ANTHROPIC_AUTH_TOKEN: 'ambient',
    ANTHROPIC_BASE_URL: 'https://ambient.invalid',
    ANTHROPIC_CUSTOM_HEADERS: 'X-Project: ambient',
    CLAUDE_CODE_OAUTH_TOKEN: 'ambient',
    CLAUDE_CONFIG_DIR: 'ambient',
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_ACCESS_KEY_ID: 'ambient',
    OPENAI_API_KEY: 'ambient',
    OpenAI_Base_URL: 'https://ambient.invalid',
    CODEX_API_KEY: 'ambient',
    AZURE_OPENAI_API_KEY: 'ambient'
  }
  const command = () => ({ command: process.execPath, prefixArgs: [] })
  const deps: StructuredAgentModelCatalogDeps = {
    stateDirectory: 'unused',
    resolveLaunchArgs: () => [],
    resolveWorkspacePath: async () => {
      throw new Error('unexpected workspace')
    },
    resolveClaudeAuthPolicy: () => ({ account: 'managed' }),
    resolveClaudeCommand: command,
    resolveCodexCommand: command,
    resolveShellEnvironmentPolicy: () => ({ inheritAll: true, names: [] }),
    resolveEnvironment: async () => shell
  }
  const prepare = async (
    resolveAgentLaunchEnv?: StructuredAgentModelCatalogDeps['resolveAgentLaunchEnv']
  ) => {
    const settings = { ...deps, resolveAgentLaunchEnv }
    const context = {
      deps: settings,
      environment: createStructuredAgentEnvironmentResolvers(settings),
      home: 'selected',
      cwd: 'empty',
      signal: new AbortController().signal
    }
    const claude = await resolveClaudeReviewProgram(context)
    const codex = await resolveCodexReviewProgram(context)
    for (const env of [claude.inheritedEnv, codex.env]) {
      expect(Object.values(env).join('\n')).not.toContain('ambient')
    }
    return { claude: claude.inheritedEnv, codex: codex.env }
  }
  const saved = await prepare()
  expect(saved.claude).toMatchObject({ LANG: 'en_US.UTF-8', CLAUDE_CONFIG_DIR: 'selected' })
  expect(saved.claude).not.toHaveProperty('ANTHROPIC_API_KEY')
  expect(saved.claude).not.toHaveProperty('CLAUDE_CODE_USE_BEDROCK')
  expect(saved.codex).toMatchObject({ LANG: 'en_US.UTF-8', CODEX_HOME: 'selected' })
  expect(saved.codex).not.toHaveProperty('OPENAI_API_KEY')
  const claude = { ANTHROPIC_API_KEY: 'configured', ANTHROPIC_BASE_URL: 'https://selected.invalid' }
  const codex = { OPENAI_API_KEY: 'configured' }
  const explicit = await prepare((agent) => (agent === 'claude' ? claude : codex))
  expect(explicit.claude).toMatchObject(claude)
  expect(explicit.codex).toMatchObject(codex)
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
