import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { claudeBotSessionOptions } from './claude-bot-session-options'
import { resolveClaudeLaunchPartFixture } from './claude-structured-launch-part.test-fixture'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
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
    { refused: { envToDelete: [], mcpConfig: false }, mcpServersDelivery: 'initialize' },
    async () => true
  )
  expect(options.strictMcpConfig).toBeUndefined()
  expect(options.tools).toEqual([])
  expect(options.disallowedTools).toEqual(
    expect.arrayContaining(['mcp__*', 'ListMcpResourcesTool', 'ReadMcpResourceTool'])
  )
})

function autoCompactOptions(basis: {
  readOnly?: ReadOnlySessionMode
  autoCompactPercent?: number
}) {
  return claudeBotSessionOptions(
    { instructions: async () => null, ...basis },
    NO_LINKED_SKILLS,
    SessionMcpTools.none,
    { refused: { envToDelete: [], mcpConfig: false }, mcpServersDelivery: 'argv' }
  )
}

describe('claudeBotSessionOptions auto compact', () => {
  it('passes the threshold in flag settings, where settings files cannot override it', async () => {
    expect((await autoCompactOptions({ autoCompactPercent: 40 })).settings).toEqual({
      env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '40' }
    })
  })

  it('keeps a reply-only run’s hooks off when it adds the threshold', async () => {
    expect(
      (await autoCompactOptions({ readOnly: 'reply-only', autoCompactPercent: 55 })).settings
    ).toEqual({
      disableAllHooks: true,
      env: { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '55' }
    })
  })

  it('adds no settings when the bot keeps Claude Code’s own threshold', async () => {
    expect((await autoCompactOptions({})).settings).toBeUndefined()
  })
})
