import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as account from './claude-launch-account'
import { requireExternalClaudePolicy } from './claude-external-managed-policy'
import { claudeStructuredLaunchPart } from './claude-structured-launch-resolution'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import type { StructuredAgentLaunchBasis } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'

vi.mock('./claude-external-managed-policy', () => ({
  requireExternalClaudePolicy: vi.fn(async () => {})
}))

it('checks policy under the final routed account and preparation environment before launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-account-policy-'))
  const selected = join(directory, 'selected-account')
  try {
    vi.spyOn(account, 'prepareClaudeLaunchAccount').mockImplementationOnce(async (_router, env) => {
      env.FIXTURE_POLICY_SOURCE = 'selected'
      return { route: 'managed', accountId: 'selected', home: selected }
    })
    vi.mocked(requireExternalClaudePolicy).mockImplementationOnce(async (_cwd, home, env) => {
      if (
        home === selected &&
        env.CLAUDE_CONFIG_DIR === selected &&
        env.FIXTURE_POLICY_SOURCE === 'selected'
      ) {
        throw new Error('Selected account policy refused')
      }
    })
    const record = agentSessionRecordFixture({
      sessionId: 'a2a-routed-policy',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: directory }
    })
    const basis: StructuredAgentLaunchBasis = {
      record,
      launchDirectory: async () => directory,
      baseEnvironment: async () => ({ HOME: directory }),
      launchEnv: () => ({}),
      environment: async () => ({}),
      visuals: async () => null,
      instructions: async () => 'Public instructions',
      toolServers: async () => SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {},
      commandSettings: () => ({}),
      permissionMode: 'full-access',
      readOnly: 'external-a2a',
      toolFree: true
    }
    await expect(
      claudeStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        resolveCommand: () => ({ command: '/synthetic/claude', prefixArgs: [] }),
        resolveAuthPolicy: () => ({ account: 'system' }),
        cliFlags: { check: async () => 'supported' },
        hasTranscript: async () => false
      })(basis, {
        sessionId: record.sessionId,
        workspaceId: 'workspace',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      })
    ).rejects.toThrow('Selected account policy refused')
  } finally {
    vi.restoreAllMocks()
    await rm(directory, { recursive: true, force: true })
  }
})
