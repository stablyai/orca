import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { piRpcLaunchPart } from '../../pi/rpc/launch/rpc-launch-resolution'
import { buildPiRpcLaunch, type PiRpcLaunchOptions } from '../../pi/rpc/launch/rpc-launch'
import { piLaunchKey } from '../../pi/rpc/relay/pi-relay-launch'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'

vi.mock('../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: () => true
}))

it('refuses unverified Pi capabilities and inherited launch resources at both boundary layers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'a2a-pi-boundary-'))
  try {
    const record = agentSessionRecordFixture({
      sessionId: 'pi-external-boundary',
      provider: 'pi',
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: directory }
    })
    const basis: StructuredAgentLaunchBasis = {
      record,
      launchDirectory: async () => directory,
      baseEnvironment: async () => ({}),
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
    const identity = {
      sessionId: record.sessionId,
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'pi' as const,
      providerHandle: null
    }
    for (const version of ['1.0.3', null]) {
      await expect(
        piRpcLaunchPart({
          dataDirectory: directory,
          resolveCommand: () => '/synthetic/pi',
          probeVersion: async () => ({ version })
        })(basis, identity)
      ).rejects.toThrow('verified Pi 1.0.4')
    }
    await expect(
      piRpcLaunchPart({
        dataDirectory: directory,
        resolveCommand: () => '/synthetic/pi',
        probeVersion: async () => ({ version: '1.8.0' })
      })(
        {
          ...basis,
          commandSettings: () => ({
            agentCmdOverrides: { pi: `"${process.execPath}" --extension /private/plugin` }
          })
        },
        identity
      )
    ).rejects.toThrow('without prefix arguments')
    const restricted = await piRpcLaunchPart({
      dataDirectory: directory,
      resolveCommand: () => '/synthetic/pi',
      probeVersion: async () => ({ version: '1.8.0' }),
      extensionPolicy: () => ({ managed: false, rosterFallback: true })
    })(basis, identity)
    expect(restricted.launch.rosterExtension).toBeUndefined()
    const valid: PiRpcLaunchOptions = {
      command: '/synthetic/pi',
      cwd: directory,
      fullAccess: true,
      externalReplyOnly: true,
      tools: 'none',
      instructionsFile: join(directory, 'public.md')
    }
    expect(buildPiRpcLaunch(valid).args).toContain('--no-tools')
    const widened: Partial<PiRpcLaunchOptions>[] = [
      { prefixArgs: ['--extension', '/private/plugin'] },
      { extraArgs: ['--tools', 'read'] },
      { backgroundCompactionExtension: join(directory, 'background-compaction.ts') },
      { rosterExtension: join(directory, 'orca-subagents.ts') },
      { botTools: { extension: '/private/tools', servers: '{}' } },
      { skillDirs: ['/private/skills'] },
      { tools: 'read' },
      { tools: undefined },
      { instructionsFile: undefined }
    ]
    for (const inherited of widened) {
      expect(() => buildPiRpcLaunch({ ...valid, ...inherited })).toThrow(
        'refuses inherited Pi launch resources'
      )
    }
    const relay = { ...valid, previous: null, externalReplyOnly: false }
    const compactingRelay = {
      ...relay,
      backgroundCompactionExtension: join(directory, 'background-compaction.ts')
    }
    expect(
      new Set([
        piLaunchKey(relay),
        piLaunchKey(compactingRelay),
        piLaunchKey({ ...relay, rosterExtension: join(directory, 'orca-subagents.ts') }),
        piLaunchKey({ ...relay, externalReplyOnly: true })
      ]).size
    ).toBe(4)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
