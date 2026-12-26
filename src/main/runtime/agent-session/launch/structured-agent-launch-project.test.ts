import { expect, it } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import {
  composeStructuredLaunch,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'
function makeSources(
  provider: 'claude' | 'codex',
  overrides: Partial<StructuredAgentLaunchSources> = {}
) {
  const definition = provider === 'codex' ? CODEX_STRUCTURED_AGENT : CLAUDE_STRUCTURED_AGENT
  const record = {
    ...agentSessionRecordFixture(),
    provider,
    providerHandleChain: [],
    accountHome: agentSessionAccountHome(definition, `/homes/${provider}`)
  }
  const sources: StructuredAgentLaunchSources = {
    store: {
      selectWritableRecord: () => ({ kind: 'writable', record }),
      requireWritableRecord: () => record,
      pinLaunchDirectory: async () => record
    },
    resolveWorkspacePath: async () => '/workspace',
    resolveBaseEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveAgentEnvironment: async () => ({ PATH: '/usr/bin' }),
    ...overrides
  }
  const identity = {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: record.location.executionHostId,
    agent: provider,
    providerHandle: null
  }
  return { definition, sources, identity }
}

it('refuses to combine project guidance with another host MCP scope in either launch order', async () => {
  const bot = makeTestBot({ projectId: 'project-a' })
  const { definition, sources, identity } = makeSources('codex', {
    resolveInstructions: async (_record, _cwd, _skills, _eachStart, pin) => {
      pin?.(bot, undefined, {})
      return 'Project A'
    },
    resolveToolServers: async (_record, _cwd, _relays, _token, pin) => {
      pin?.({ ...bot, projectId: 'project-b' })
      return SessionMcpTools.none
    }
  })
  for (const toolsFirst of [false, true]) {
    const launch = composeStructuredLaunch(definition, sources, async (basis) => {
      if (toolsFirst) {
        await basis.toolServers()
        await basis.instructions()
      } else {
        await basis.instructions()
        await basis.toolServers()
      }
      return { launch: {}, env: {}, inheritedEnvToDelete: [] }
    })
    await expect(launch({ identity, spawnToken: 'spawn' })).rejects.toThrow(
      'project changed during launch'
    )
  }
})
