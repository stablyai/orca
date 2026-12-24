import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import { argumentProblemOf } from '../native-chat/agent-launch/structured-agent-arguments-error'
import { agentCliInstallationProblemOf } from '../native-chat/agent-launch/agent-cli-installation-error'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { readAgentSessionRefusalDetails } from '../../shared/agent-session/failures/agent-session-refusal-details'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { COPILOT_LAUNCH_SPEC } from './copilot-acp-launch-spec'
import { copilotUserHome, resolveCopilotUserLaunchArgs } from './copilot-acp-user-launch-args'

const tempDirs: string[] = []

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('resolveCopilotUserLaunchArgs', () => {
  it('forwards safe Copilot ACP flags, expands ~ on path flags, and drops permission-widening, Orca-owned, and unknown flags', () => {
    expect(
      resolveCopilotUserLaunchArgs(
        [
          '--yolo',
          '--allow-all',
          '--allow-all-tools',
          '--allow-all-paths',
          '--allow-all-urls',
          '--allow-tool',
          'shell(git:*)',
          'write',
          '--allow-url=example.com',
          '--assisted-approval',
          '--trust-folder',
          '--allow-all-mcp-server-instructions',
          '--mcp-github-auth',
          'srv=https://example.com',
          '--extension-preload',
          '/tmp/preload.mjs',
          '--extension-sdk-path',
          '/tmp/sdk',
          '--model',
          'claude-sonnet-4',
          '--reasoning-effort',
          'high',
          '--mode',
          'plan',
          '--plan',
          '--autopilot',
          '--resume',
          'abc123',
          '--continue',
          '--no-custom-instructions',
          '-p',
          '--sandbox',
          '--prompt',
          '--experimental',
          '-context',
          'default',
          '--context',
          'default',
          '--agent=reviewer',
          '--add-dir',
          '~/docs',
          '--add-dir=~/extra',
          '--plugin-dir',
          '~',
          '--log-dir',
          '~/logs',
          '--log-level=warning',
          '--additional-mcp-config',
          '@~/mcp.json',
          '--add-github-mcp-tool',
          'get_issue',
          '--add-github-mcp-toolset=default',
          '--enable-mcp-server',
          'custom-mcp',
          '--disable-mcp-server',
          'github-mcp-server',
          '--auto-tier',
          'balanced',
          '--max-ai-credits',
          '100',
          '--max-autopilot-continues',
          '3',
          '--deny-tool',
          'shell(git push)',
          'write(.env)',
          '--deny-url=evil.example',
          '--available-tools',
          'view',
          'grep',
          '--excluded-tools',
          'web_fetch',
          '--secret-env-vars',
          'MY_SECRET',
          'OTHER_SECRET',
          '--disable-builtin-mcps',
          '--disable-client-telemetry',
          '--disallow-temp-dir',
          '--enable-all-github-mcp-tools',
          '--experimental',
          '--no-ask-user',
          '--no-auto-update',
          '--sandbox',
          '--unknown-flag',
          'ignored',
          '--',
          '--context',
          'long_context'
        ],
        '/Users/dev',
        'darwin'
      )
    ).toEqual([
      '--context',
      'default',
      '--agent',
      'reviewer',
      '--add-dir',
      '/Users/dev/docs',
      '--add-dir',
      '/Users/dev/extra',
      '--plugin-dir',
      '/Users/dev',
      '--log-dir',
      '/Users/dev/logs',
      '--log-level',
      'warning',
      '--additional-mcp-config',
      '@~/mcp.json',
      '--add-github-mcp-tool',
      'get_issue',
      '--add-github-mcp-toolset',
      'default',
      '--enable-mcp-server',
      'custom-mcp',
      '--disable-mcp-server',
      'github-mcp-server',
      '--auto-tier',
      'balanced',
      '--max-ai-credits',
      '100',
      '--max-autopilot-continues',
      '3',
      '--deny-tool',
      'shell(git push)',
      'write(.env)',
      '--deny-url',
      'evil.example',
      '--available-tools',
      'view',
      'grep',
      '--excluded-tools',
      'web_fetch',
      '--secret-env-vars',
      'MY_SECRET',
      'OTHER_SECRET',
      '--disable-builtin-mcps',
      '--disable-client-telemetry',
      '--disallow-temp-dir',
      '--enable-all-github-mcp-tools',
      '--experimental',
      '--no-ask-user',
      '--no-auto-update',
      '--sandbox'
    ])
  })

  it('expands Windows home paths using win32 semantics and USERPROFILE', () => {
    expect(copilotUserHome({ USERPROFILE: 'C:\\Users\\neil', HOME: '/ignored' }, 'win32')).toBe(
      'C:\\Users\\neil'
    )
    expect(copilotUserHome({ UserProfile: 'C:\\Users\\neil', HOME: '/ignored' }, 'win32')).toBe(
      'C:\\Users\\neil'
    )
    expect(
      resolveCopilotUserLaunchArgs(
        ['--add-dir', '~\\docs', '--plugin-dir=~/plugins'],
        'C:\\Users\\neil',
        'win32'
      )
    ).toEqual(['--add-dir', 'C:\\Users\\neil\\docs', '--plugin-dir', 'C:\\Users\\neil\\plugins'])
  })

  it('scrubs case-varied Copilot permission env vars from the child env on win32', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const env: Record<string, string> = {
      copilot_allow_all: '1',
      Copilot_Assisted_Approval: '1',
      GH_HOST: 'github.example.com'
    }

    const envToDelete = COPILOT_LAUNCH_SPEC.scrubEnvironment?.(env, {}) ?? []
    const childEnv = resolveProviderChildEnv(
      { env, envToDelete },
      { COPILOT_ALLOW_ALL: '1', copilot_assisted_approval: '1', SYSTEMROOT: 'C:\\Windows' }
    )

    expect(env).toEqual({ GH_HOST: 'github.example.com' })
    expect(childEnv).toEqual({ GH_HOST: 'github.example.com', SYSTEMROOT: 'C:\\Windows' })
  })

  it('rejects malformed allowed flags with Copilot StructuredAgentArgumentsError that round-trips through refusal and failure readers', () => {
    for (const [bad, option, problem] of [
      [['--context'], '--context', 'missingValue'],
      [['--context=  '], '--context', 'missingValue'],
      [['--context', '--sandbox'], '--context', 'missingValue'],
      [['--agent'], '--agent', 'missingValue'],
      [['--add-dir', '--'], '--add-dir', 'missingValue'],
      [['--deny-tool'], '--deny-tool', 'missingValue'],
      [['--deny-tool='], '--deny-tool', 'missingValue'],
      [['--deny-tool', '--context', 'default'], '--deny-tool', 'missingValue'],
      [['--available-tools', '   '], '--available-tools', 'missingValue'],
      [['--sandbox=true'], '--sandbox', 'unsupportedOption'],
      [['--sandbox='], '--sandbox', 'unsupportedOption']
    ] as const) {
      let caught: unknown
      try {
        resolveCopilotUserLaunchArgs(bad)
      } catch (error) {
        caught = error
      }
      const parsed = argumentProblemOf(caught)
      expect(parsed).toEqual({ agent: 'Copilot', option, problem })
      const details = { reason: 'attachFailed' as const, argumentProblem: parsed }
      expect(readAgentSessionRefusalDetails('agent_session_operation_invalid', details)).toEqual(
        details
      )
      expect(
        readAgentSessionFailureFact({ kind: 'startFailed', argumentProblem: parsed })
      ).toMatchObject({ kind: 'startFailed', argumentProblem: parsed })
    }
  })

  it('applies saved Copilot Arguments in acpStructuredLaunchPart while guarding ask and readOnly/toolFree', async () => {
    const home = tempDir('copilot-launch-home-')
    const stateDir = tempDir('copilot-launch-state-')
    const cwd = join(home, 'workspace')
    mkdirSync(cwd, { recursive: true })

    const identity = {
      sessionId: 's1',
      workspaceId: 'w1',
      hostId: 'local',
      agent: 'copilot' as const,
      providerHandle: null
    }
    const hostEnv = { HOME: home, USERPROFILE: home, PATH: '' }
    const resolveLaunch = async (
      launchArgs: string[],
      overrides: Partial<StructuredAgentLaunchBasis> = {},
      version = '1.0.119'
    ) => {
      const part = acpStructuredLaunchPart(COPILOT_LAUNCH_SPEC, {
        savedSession: { hasProviderTurn: async () => false },
        resolveCommand: () => '/usr/local/bin/copilot',
        resolveLaunchArgs: () => launchArgs,
        probeVersion: async () => ({ status: 'supported', version }),
        dataDirectory: stateDir
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpStructuredLaunchPart reads only accountHome and providerHandleChain on record.
      const record = {
        accountHome: { variable: 'COPILOT_HOME', path: join(home, '.copilot') },
        providerHandleChain: []
      } as never
      const basis: StructuredAgentLaunchBasis = {
        record,
        launchDirectory: async () => cwd,
        baseEnvironment: async () => ({ ...hostEnv }),
        launchEnv: () => ({}),
        environment: async () => ({ ...hostEnv }),
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly: null,
        toolFree: false,
        permissionMode: 'ask',
        ...overrides
      }
      return (await part(basis, identity)).launch
    }

    const askLaunch = await resolveLaunch([
      '--yolo',
      '--allow-all-tools',
      '--context',
      'default',
      '--agent',
      'reviewer',
      '--deny-tool',
      'shell(git push)'
    ])
    expect(askLaunch.fullAccess).toBe(false)
    expect(askLaunch.args).toEqual([
      '--acp',
      '--context',
      'default',
      '--agent',
      'reviewer',
      '--deny-tool',
      'shell(git push)'
    ])

    const scratchDir = join(stateDir, 'chat-scratch', '0123456789abcdef0123456789abcdef')
    const visuals = {
      folder: scratchDir,
      skill: {
        skillsRoot: join(stateDir, 'skills'),
        pluginDir: join(stateDir, 'plugin')
      }
    }
    const visualsLaunch = await resolveLaunch([], { visuals: async () => visuals })
    expect(visualsLaunch.args).toEqual(['--acp', '--add-dir', scratchDir])
    expect(visualsLaunch.additionalDirectories).toEqual([scratchDir])

    const readOnlyLaunch = await resolveLaunch(['--context', 'default', '--agent', 'reviewer'], {
      readOnly: 'look-around',
      visuals: async () => visuals
    })
    expect(readOnlyLaunch.args).toEqual(['--acp'])
    expect(readOnlyLaunch.additionalDirectories).toBeUndefined()

    const toolFreeLaunch = await resolveLaunch(['--context', 'default', '--agent', 'reviewer'], {
      toolFree: true,
      visuals: async () => visuals
    })
    expect(toolFreeLaunch.args).toEqual(['--acp'])
    expect(toolFreeLaunch.additionalDirectories).toBeUndefined()

    // Copilot 1.0.88-1.0.118 runs Ask/Full access without allow_all and requires 1.0.119 for auto.
    const legacyAsk = await resolveLaunch([], { permissionMode: 'ask' }, '1.0.116')
    expect(legacyAsk.spec.permissionModeConfig).toBeUndefined()
    const modernAuto = await resolveLaunch([], { permissionMode: 'auto' }, '1.0.119')
    expect(modernAuto.spec.permissionModeConfig?.values.auto).toBe('auto')
    const legacyAutoError = await resolveLaunch([], { permissionMode: 'auto' }, '1.0.116').catch(
      (error: unknown) => error
    )
    expect(agentCliInstallationProblemOf(legacyAutoError)).toEqual({
      agent: 'copilot',
      installedVersion: '1.0.116',
      minimumVersion: '1.0.119'
    })
  })
})
