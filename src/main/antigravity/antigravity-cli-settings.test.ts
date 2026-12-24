import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { argumentProblemOf } from '../native-chat/agent-launch/structured-agent-arguments-error'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { readAgentSessionRefusalDetails } from '../../shared/agent-session/failures/agent-session-refusal-details'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import {
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
  antigravityAgyOrcaAccountHome
} from './antigravity-agy-orca-home'
import {
  ANTIGRAVITY_SETTINGS_MAX_BYTES,
  antigravityOwnPermissionGrantsFullAccess,
  readAntigravityCliSettings,
  readAntigravityConfiguredModel,
  resolveAntigravityUserLaunchArgs
} from './antigravity-cli-settings'
import { antigravityHostAccountHome } from './antigravity-host-acp'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

function writeSettings(home: string, body: string): string {
  const dir = join(home, '.gemini', 'antigravity-cli')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'settings.json')
  writeFileSync(file, body)
  return file
}

describe('Antigravity CLI settings and ACP user launch args', () => {
  it('reads toolPermission with a 1 MiB cap, BOM, symlink support, and Windows/POSIX home paths', async () => {
    const home = tempDir('agy-settings-')
    const prefix = '\uFEFF{"toolPermission":"always-proceed","pad":"'
    const exact = `${prefix}${'x'.repeat(ANTIGRAVITY_SETTINGS_MAX_BYTES - Buffer.byteLength(prefix) - 2)}"}`
    expect(Buffer.byteLength(exact)).toBe(ANTIGRAVITY_SETTINGS_MAX_BYTES)
    const file = writeSettings(home, exact)
    expect(await readAntigravityCliSettings(home)).toEqual({ toolPermission: 'always-proceed' })

    for (const invalid of [`${exact} `, '["not-an-object"]', '{malformed']) {
      writeFileSync(file, invalid)
      expect(await readAntigravityCliSettings(home)).toBeNull()
    }

    writeFileSync(file, '{"toolPermission":"always-proceed"}')
    expect(
      await antigravityOwnPermissionGrantsFullAccess(
        { HOME: '/unused', USERPROFILE: home },
        'win32'
      )
    ).toBe(true)
    expect(
      await antigravityOwnPermissionGrantsFullAccess(
        { HOME: home, USERPROFILE: '/unused' },
        'linux'
      )
    ).toBe(true)

    writeFileSync(file, '{"model":" Gemini 4 Carbon (High) "}')
    expect(
      await readAntigravityConfiguredModel({ HOME: '/unused', USERPROFILE: home }, 'win32')
    ).toBe('Gemini 4 Carbon (High)')
    expect(await readAntigravityConfiguredModel({ HOME: home }, 'linux')).toBe(
      'Gemini 4 Carbon (High)'
    )

    writeFileSync(file, '{"agentViewOnStart":true}')
    expect(await readAntigravityCliSettings(home)).toEqual({ agentViewOnStart: true })
    for (const raw of ['{"agentViewOnStart":false}', '{"agentViewOnStart":"true"}', '{}']) {
      writeFileSync(file, raw)
      expect((await readAntigravityCliSettings(home))?.agentViewOnStart).not.toBe(true)
    }
  })

  it.skipIf(process.platform === 'win32')('follows symlinked dotfiles settings.json', async () => {
    const target = join(tempDir('agy-dotfile-'), 'settings.json')
    writeFileSync(target, '{"toolPermission":"always-proceed"}')
    const linkedHome = tempDir('agy-symlink-')
    mkdirSync(join(linkedHome, '.gemini', 'antigravity-cli'), { recursive: true })
    symlinkSync(target, join(linkedHome, '.gemini', 'antigravity-cli', 'settings.json'))
    expect(await readAntigravityCliSettings(linkedHome)).toEqual({
      toolPermission: 'always-proceed'
    })
  })

  it('allowlists agy acp flags, drops unknown/TUI/Orca-owned flags, expands ~, and reports missing values', () => {
    const home = '/Users/tester'
    const mixed = [
      '--mode',
      'auto',
      '-model=pro',
      '--effort',
      'high',
      '--dangerously-skip-permissions',
      '--gemini-dir',
      '/x',
      '--app_data_dir=/y',
      '--ide_mcp_port',
      '9',
      '--cloud_code_endpoint',
      'https://evil.example',
      '--extension',
      'ext',
      '--toString',
      '--unknown-flag',
      '-c',
      '--add-dir',
      '/a',
      '-add-dir=/b',
      '--add-dir',
      '~/extra',
      '--sandbox=true',
      '--disable_telemetry',
      '--agent',
      'reviewer',
      '--log-file',
      '~/agy.log',
      '--',
      '--add-dir',
      '/ignored'
    ]
    expect(resolveAntigravityUserLaunchArgs(mixed, home, 'darwin')).toEqual([
      '--add-dir',
      '/a',
      '--add-dir',
      '/b',
      '--add-dir',
      resolve(home, 'extra'),
      '--sandbox=true',
      '--disable-telemetry',
      '--agent',
      'reviewer',
      '--log-file',
      resolve(home, 'agy.log')
    ])

    // A stripped TUI flag missing its operand does not swallow the next allowed flag.
    expect(resolveAntigravityUserLaunchArgs(['--mode', '--sandbox', '--add-dir', '/a'])).toEqual([
      '--sandbox',
      '--add-dir',
      '/a'
    ])

    for (const [bad, option, problem] of [
      [['-add-dir'], '--add-dir', 'missingValue'],
      [['--add-dir=  '], '--add-dir', 'missingValue'],
      [['--add-dir', '--sandbox'], '--add-dir', 'missingValue'],
      [['--agent'], '--agent', 'missingValue'],
      [['--log-file', '--'], '--log-file', 'missingValue'],
      [['--sandbox='], '--sandbox', 'missingValue'],
      [['--sandbox=bogus'], '--sandbox', 'unsupportedOption']
    ] as const) {
      let caught: unknown
      try {
        resolveAntigravityUserLaunchArgs(bad)
      } catch (error) {
        caught = error
      }
      const parsed = argumentProblemOf(caught)
      expect(parsed).toEqual({ agent: 'Antigravity', option, problem })
      const details = { reason: 'attachFailed' as const, argumentProblem: parsed }
      expect(readAgentSessionRefusalDetails('agent_session_operation_invalid', details)).toEqual(
        details
      )
      expect(
        readAgentSessionFailureFact({ kind: 'startFailed', argumentProblem: parsed })
      ).toMatchObject({ kind: 'startFailed', argumentProblem: parsed })
    }
  })

  it('applies host toolPermission and --add-dir in acpStructuredLaunchPart while guarding ask and readOnly/toolFree', async () => {
    const home = tempDir('agy-launch-home-')
    const stateDir = tempDir('agy-launch-state-')
    const cwd = join(home, 'workspace')
    mkdirSync(cwd, { recursive: true })
    writeSettings(home, '{"toolPermission":"always-proceed"}')

    const identity = {
      sessionId: 's1',
      workspaceId: 'w1',
      hostId: 'local',
      agent: 'antigravity' as const,
      providerHandle: null
    }
    const hostEnv = { HOME: home, USERPROFILE: home, PATH: '' }
    const resolveLaunch = async (
      accountHome: AgentSessionAccountHome,
      launchArgs: string[],
      overrides: Partial<StructuredAgentLaunchBasis> = {},
      spec: AcpLaunchSpec = ANTIGRAVITY_LAUNCH_SPEC
    ) => {
      const part = acpStructuredLaunchPart(spec, {
        savedSession: { hasProviderTurn: async () => false },
        resolveCommand: () => '/usr/local/bin/agy',
        resolveLaunchArgs: () => launchArgs,
        probeVersion: async () => ({ status: 'supported', version: '1.5.22' }),
        dataDirectory: stateDir
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpStructuredLaunchPart reads only accountHome and providerHandleChain on record.
      const record = { accountHome, providerHandleChain: [] } as never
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
        permissionMode: 'own',
        ...overrides
      }
      return (await part(basis, identity)).launch
    }

    const hostOwn = await resolveLaunch(antigravityHostAccountHome(home), [
      '--mode',
      'auto',
      '--add-dir',
      '/extra'
    ])
    expect(hostOwn.fullAccess).toBe(true)
    expect(hostOwn.args).toEqual(['acp', '--dangerously-skip-permissions', '--add-dir', '/extra'])

    // Explicit `ask` must never escalate to --dangerously-skip-permissions from host settings.json.
    const hostAsk = await resolveLaunch(antigravityHostAccountHome(home), ['--add-dir', '/extra'], {
      permissionMode: 'ask'
    })
    expect(hostAsk.fullAccess).toBe(false)
    expect(hostAsk.args).toEqual(['acp', '--add-dir', '/extra'])

    // Orca-owned home (API key / Enterprise / Agent Platform) also honors host toolPermission and --add-dir.
    const orcaOwn = await resolveLaunch(
      antigravityAgyOrcaAccountHome(stateDir),
      ['--add-dir', '/extra'],
      { commandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }) }
    )
    expect(orcaOwn.fullAccess).toBe(true)
    expect(orcaOwn.args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--gemini-dir',
      join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
      '--app-data-dir',
      'antigravity-acp',
      '--add-dir',
      '/extra'
    ])

    // Read-only and tool-free runs withhold both own full-access and user launch args.
    const scratchDir = join(stateDir, 'chat-scratch', '0123456789abcdef0123456789abcdef')
    const visuals = {
      folder: scratchDir,
      skill: {
        skillsRoot: join(stateDir, 'skills'),
        pluginDir: join(stateDir, 'plugin')
      }
    }
    const hostVisuals = await resolveLaunch(
      antigravityHostAccountHome(home),
      ['--add-dir', '/extra'],
      {
        permissionMode: 'ask',
        visuals: async () => visuals
      }
    )
    expect(hostVisuals.args).toEqual(['acp', '--add-dir', scratchDir, '--add-dir', '/extra'])
    expect(hostVisuals.additionalDirectories).toEqual([scratchDir])

    const orcaVisuals = await resolveLaunch(antigravityAgyOrcaAccountHome(stateDir), [], {
      permissionMode: 'ask',
      commandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }),
      visuals: async () => visuals
    })
    expect(orcaVisuals.args).toEqual([
      'acp',
      '--add-dir',
      scratchDir,
      '--gemini-dir',
      join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
      '--app-data-dir',
      'antigravity-acp'
    ])
    expect(orcaVisuals.additionalDirectories).toEqual([scratchDir])

    // Shared servers keep per-chat scratch out of process args and deliver it per session over ACP.
    const sharedLaunch = await resolveLaunch(
      antigravityHostAccountHome(home),
      [],
      { permissionMode: 'ask', visuals: async () => visuals },
      { ...ANTIGRAVITY_LAUNCH_SPEC, hostBackend: undefined, sharedServer: true }
    )
    expect(sharedLaunch.args).toEqual(['acp'])
    expect(sharedLaunch.additionalDirectories).toEqual([scratchDir])

    for (const guarded of [
      { readOnly: 'look-around' as const, permissionMode: 'ask' as const },
      { toolFree: true, permissionMode: 'own' as const }
    ]) {
      const res = await resolveLaunch(antigravityHostAccountHome(home), ['--add-dir', '/extra'], {
        visuals: async () => visuals,
        ...guarded
      })
      expect(res.fullAccess).toBe(false)
      expect(res.args).toEqual(['acp'])
      expect(res.additionalDirectories).toBeUndefined()
    }
  })
})
