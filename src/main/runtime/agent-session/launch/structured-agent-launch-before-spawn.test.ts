import { expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import {
  composeStructuredLaunch,
  composeStructuredLaunchRead,
  type StructuredAgentLaunchSources
} from './structured-agent-launch-composition'

function makeSources(provider: 'claude', overrides: Partial<StructuredAgentLaunchSources> = {}) {
  const definition = CLAUDE_STRUCTURED_AGENT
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

it("runs a part's beforeSpawn only once the whole launch has resolved, never for a read", async () => {
  const beforeSpawn = vi.fn(async () => {})
  const part = async () => ({ launch: {}, env: {}, inheritedEnvToDelete: [], beforeSpawn })
  const failing = makeSources('claude', {
    resolveSessionEnv: () => Promise.reject(new Error('no session env'))
  })
  await expect(
    composeStructuredLaunch(
      failing.definition,
      failing.sources,
      part
    )({ identity: failing.identity, spawnToken: 'spawn-fails' })
  ).rejects.toThrow('no session env')
  const ok = makeSources('claude')
  await composeStructuredLaunchRead(ok.definition, ok.sources, part)(ok.identity)
  expect(beforeSpawn).not.toHaveBeenCalled()

  await composeStructuredLaunch(
    ok.definition,
    ok.sources,
    part
  )({ identity: ok.identity, spawnToken: 'spawn-ok' })
  expect(beforeSpawn).toHaveBeenCalledOnce()
})
