import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { createClaudeCliFlagSupport } from '../../cli-capabilities/claude-cli-flag-support'
import { claudeBotSessionOptions } from './claude-bot-session-options'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

async function launchOptions(
  version: string | null,
  instructions: string | null = null,
  probe: Promise<string | null> = Promise.resolve(version)
) {
  const cliFlags = createClaudeCliFlagSupport({
    probe: () => probe,
    keyOf: async () => '/usr/bin/claude\n1\n/repo',
    budgetMs: 500,
    now: () => 0
  })
  const flags = await resolveClaudeLaunchFlags({ cliFlags }, 'session-1', {
    command: '/usr/bin/claude',
    cwd: '/repo',
    env: {}
  })
  const tools = await SessionMcpTools.for(
    { grant: async () => ({ origin: 'http://127.0.0.1:1', token: 'fixture-token' }) },
    { bot: null, agent: 'claude' },
    {
      host: {
        folder: '/host',
        servers: [{ name: 'docs', command: 'docs-mcp', args: [], env: { DOCS_TOKEN: 'fixture' } }]
      }
    }
  )
  return claudeBotSessionOptions(
    { instructions: async () => instructions },
    NO_LINKED_SKILLS,
    tools,
    flags
  )
}

// Per-folder sections in the system prompt stop it caching across folders; before 2.1.268 the
// SDK re-rendered the first message they move to on every request.
it.each([
  ['2.1.346', null, { type: 'preset', preset: 'claude_code', excludeDynamicSections: true }],
  [
    '2.1.268',
    'Bot rules.',
    { type: 'preset', preset: 'claude_code', append: 'Bot rules.', excludeDynamicSections: true }
  ],
  ['2.1.267', null, undefined],
  ['2.1.267', 'Bot rules.', { type: 'preset', preset: 'claude_code', append: 'Bot rules.' }],
  [null, null, undefined],
  [null, 'Bot rules.', { type: 'preset', preset: 'claude_code', append: 'Bot rules.' }]
] as const)(
  'moves dynamic prompt sections only on a proven Claude %s (instructions: %s)',
  async (version, instructions, systemPrompt) => {
    expect((await launchOptions(version, instructions)).systemPrompt).toEqual(systemPrompt)
  }
)

it('moves dynamic prompt sections on a version probe slower than the cached check', async () => {
  // A cold version cache must not drop the flag, or a resume would change the prompt prefix.
  vi.useFakeTimers()
  try {
    let answer: (version: string) => void = () => {}
    const probe = new Promise<string>((resolve) => (answer = resolve))
    const options = launchOptions('2.1.346', null, probe)
    await vi.advanceTimersByTimeAsync(1_000)
    answer('2.1.346')
    expect((await options).systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      excludeDynamicSections: true
    })
  } finally {
    vi.useRealTimers()
  }
})

it('keeps look-around runs ephemeral in Claude without stripping tools and still resumes legacy transcripts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'claude-look-around-'))
  roots.push(root)
  const accountHome = join(root, 'claude-home')
  const repo = join(root, 'repo')
  const savedSessionId = '11111111-1111-4111-8111-111111111111'
  const handle = claudeProviderHandle(savedSessionId, 'leaf-1')
  const resolve = async (readOnly: 'look-around' | null, hasSavedTranscript: boolean) => {
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'claude',
      providerHandleChain: [
        { linkId: 'link-1', handle, origin: 'created' as const, mintedAtFence: 1, observedAt: 1 }
      ],
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: accountHome }
    }
    return resolveClaudeLaunchPartFixture(
      record,
      { cwd: repo, providerHandle: handle, readOnly },
      { hasTranscript: async () => hasSavedTranscript }
    )
  }

  const ephemeralLook = await resolve('look-around', false)
  expect(ephemeralLook.launch.options.persistSession).toBe(false)
  expect(ephemeralLook.launch.options.tools).toBeUndefined()
  expect(ephemeralLook.launch.options.strictMcpConfig).toBeUndefined()
  expect(ephemeralLook.launch.resumesTranscript).toBe(false)
  expect(ephemeralLook.launch.options.resume).toBeUndefined()
  expect(ephemeralLook.launch.options.sessionId).toBe(savedSessionId)

  const legacyLook = await resolve('look-around', true)
  expect(legacyLook.launch.options.persistSession).toBe(false)
  expect(legacyLook.launch.resumesTranscript).toBe(true)
  expect(legacyLook.launch.options.resume).toBe(savedSessionId)

  const normal = await resolve(null, false)
  expect(normal.launch.options.persistSession).toBeUndefined()
  expect(normal.launch.resumesTranscript).toBe(true)
  expect(normal.launch.options.resume).toBe(savedSessionId)
})

it('denies every MCP tool when a managed-mcp.json rules out strict MCP for a tidy-up', async () => {
  const options = await claudeBotSessionOptions(
    { instructions: async () => null, readOnly: 'reply-only' },
    NO_LINKED_SKILLS,
    SessionMcpTools.none,
    {
      refused: { envToDelete: [], mcpConfig: false },
      mcpServersDelivery: 'initialize',
      excludeDynamicSections: false
    },
    async () => true
  )
  expect(options.strictMcpConfig).toBeUndefined()
  expect(options.tools).toEqual([])
  expect(options.disallowedTools).toEqual(
    expect.arrayContaining(['mcp__*', 'ListMcpResourcesTool', 'ReadMcpResourceTool'])
  )
})
