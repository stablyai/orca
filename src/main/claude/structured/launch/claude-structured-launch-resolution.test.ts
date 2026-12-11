import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
import {
  claudeStructuredLaunchPart,
  type ClaudeStructuredLaunchPartDeps
} from './claude-structured-launch-resolution'

vi.mock('../../../mcp-servers/session-host-mcp-delivery', () => ({
  deliverHostMcpServers: async (_sessionId: string, _agent: string, tools: SessionMcpTools) =>
    tools,
  noteSessionIgnoresHostMcp: () => {}
}))

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

async function launchEnv(
  prepareCodexHome?: ClaudeStructuredLaunchPartDeps['prepareCodexHome'],
  environment: Record<string, string> = {}
): Promise<Record<string, string>> {
  const root = mkdtempSync(join(tmpdir(), 'claude-codex-home-'))
  roots.push(root)
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'claude',
    providerHandleChain: [],
    accountHome: agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, join(root, 'claude'))
  }
  const part = await claudeStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    resolveCommand: () => ({ command: 'claude', prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    hasTranscript: async () => false,
    ...(prepareCodexHome ? { prepareCodexHome } : {})
  })(
    {
      record,
      launchDirectory: async () => root,
      baseEnvironment: async () => environment,
      launchEnv: () => ({}),
      environment: async () => environment,
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      readOnly: null,
      toolFree: false
    },
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'claude',
      providerHandle: null
    }
  )
  return part.env
}

describe('claudeStructuredLaunchPart Codex account home (#63518)', () => {
  it('gives the chat the selected Codex account home, as Orca terminals get it', async () => {
    const env = await launchEnv(async () => '/orca/codex-accounts/acct/home')

    expect(env.CODEX_HOME).toBe('/orca/codex-accounts/acct/home')
  })

  it('keeps the inherited CODEX_HOME when the system ~/.codex is selected', async () => {
    const env = await launchEnv(async () => null, { CODEX_HOME: '/user/codex' })

    expect(env.CODEX_HOME).toBe('/user/codex')
  })

  it('still starts the Claude chat when Codex account preparation fails', async () => {
    const env = await launchEnv(async () => {
      throw new Error('managed Codex home unavailable')
    })

    expect(env.CODEX_HOME).toBeUndefined()
  })
})
