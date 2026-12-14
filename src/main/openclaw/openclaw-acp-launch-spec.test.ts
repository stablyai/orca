import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { OPENCLAW_LAUNCH_SPEC } from './openclaw-acp-launch-spec'

async function resolveLaunch(
  restrictions: Pick<StructuredAgentLaunchBasis, 'readOnly' | 'toolFree'>
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-openclaw-launch-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const part = acpStructuredLaunchPart(OPENCLAW_LAUNCH_SPEC, {
    dataDirectory: root,
    inheritedEnv: {},
    resolveCommand: () => join(root, 'openclaw'),
    savedSession: { hasProviderTurn: async () => false }
  })
  const record = agentSessionRecordFixture(agentSessionLeaseFixture({ provenHandleLinkId: null }))
  const environment = async () => ({ HOME: root, USERPROFILE: root })
  return part(
    {
      ...restrictions,
      record: {
        ...record,
        provider: 'openclaw',
        providerHandleChain: [],
        accountHome: { variable: 'OPENCLAW_STATE_DIR', path: join(root, '.openclaw') }
      },
      launchDirectory: async () => root,
      baseEnvironment: environment,
      environment,
      launchEnv: () => ({}),
      commandSettings: () => ({}),
      visuals: async () => null,
      instructions: async () => null,
      toolServers: async () => SessionMcpTools.none,
      linkedSkills: async () => NO_LINKED_SKILLS,
      ownSkills: async () => [],
      linkedSkillsRefused: () => {}
    },
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'openclaw',
      providerHandle: null
    }
  )
}

it.each([
  { readOnly: 'look-around' as const, toolFree: false },
  { readOnly: null, toolFree: true }
])(
  'refuses OpenClaw launches with readOnly=$readOnly, toolFree=$toolFree',
  async (restrictions) => {
    await expect(resolveLaunch(restrictions)).rejects.toThrow(
      new Error('This provider cannot enforce read-only or tool-free sessions.')
    )
  }
)

it('resolves an unrestricted OpenClaw launch', async () => {
  const { launch } = await resolveLaunch({ readOnly: null, toolFree: false })
  expect(launch.args).toEqual(['acp'])
})
