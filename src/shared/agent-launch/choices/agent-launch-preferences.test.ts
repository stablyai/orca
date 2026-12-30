import { describe, expect, it, vi } from 'vitest'
import { toTerminalSessionOptionValues } from './agent-launch-preferences'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings,
  type AgentLaunchSettingsMutation,
  type AgentLaunchSettingsSource
} from './agent-launch-settings'
import { AgentLaunchSettingsMutation as AgentLaunchSettingsMutationSchema } from '../../rpc-contract/agent-launch/agent-launch-settings-params'
import {
  normalizeCustomTerminalAgents,
  projectCustomTerminalAgentSummaries,
  type CustomTerminalAgentUpsert
} from '../catalog/custom-terminal-agent'
import { resolveTuiAgentLaunchArgs } from './tui-agent-launch-defaults'

describe('toTerminalSessionOptionValues', () => {
  it('never lets a mode alias escalate access when permissionMode is unsupported or invalid', () => {
    expect(
      toTerminalSessionOptionValues(
        { permissionMode: 'accept-edits', mode: 'full-access' },
        'codex'
      )
    ).toBeUndefined()

    expect(
      toTerminalSessionOptionValues({ permissionMode: 123, mode: 'full-access' }, 'claude')
    ).toBeUndefined()

    expect(
      toTerminalSessionOptionValues(
        { mode: 'full-access', fastMode: 'true', agentId: 'claude' },
        'claude'
      )
    ).toEqual({ fastMode: 'true', permissionMode: 'full-access' })
  })

  it('keeps a saved Ask the terminal has no flag for, so Settings cannot widen it', () => {
    expect(toTerminalSessionOptionValues({ permissionMode: 'ask' }, 'copilot')).toEqual({
      permissionMode: 'ask'
    })
    // No flag means asking, which is stricter than a saved Auto.
    expect(toTerminalSessionOptionValues({ permissionMode: 'auto' }, 'copilot')).toBeUndefined()
    // OpenCode refuses a launch that carries an option it does not know.
    expect(toTerminalSessionOptionValues({ permissionMode: 'ask' }, 'opencode')).toBeUndefined()
  })
})

describe('a chosen permission over a flag left in stored Arguments', () => {
  const stored: AgentLaunchSettingsSource = {
    agentPermissionDefault: 'ask',
    agentPermissionOverrides: { 'claude-agent-teams': 'ask' },
    agentLaunchChoices: {},
    agentDefaultArgs: {
      claude: '--dangerously-skip-permissions --verbose',
      'claude-agent-teams': '--permission-mode acceptEdits',
      grok: '--permission-mode plan'
    }
  }
  const launchArgs = (mutation: AgentLaunchSettingsMutation) => {
    const settings = {
      ...stored,
      ...agentLaunchSettingsMutationUpdates(stored, mutation, 'linux')
    }
    return (['claude', 'claude-agent-teams', 'grok'] as const).map((agent) =>
      resolveTuiAgentLaunchArgs(agent, settings, undefined, 'posix')
    )
  }

  it('drops only the recognized flag of the agents the choice covers', () => {
    const untouched = ['--permission-mode acceptEdits', '--permission-mode plan']
    expect(launchArgs({ type: 'permission', agent: 'claude', choice: 'ask' })).toEqual([
      '--permission-mode default --verbose',
      ...untouched
    ])
    expect(launchArgs({ type: 'permission', choice: 'ask' })).toEqual([
      '--permission-mode default --verbose',
      ...untouched
    ])
    expect(launchArgs({ type: 'permissions', mode: 'manual' })).toEqual(['--verbose', ...untouched])
    expect(
      launchArgs({ type: 'launch-choices', agent: 'claude', patch: { permissionMode: 'default' } })
    ).toEqual(['--permission-mode default --verbose', ...untouched])
    expect(
      launchArgs({ type: 'launch-choices', agent: 'claude', patch: { permissionMode: 'own' } })
    ).toEqual(['--verbose', ...untouched])
  })

  it('keeps a flag typed along with the choice when none was stored', () => {
    const [, , grok] = launchArgs({
      type: 'launch-choices',
      agent: 'grok',
      patch: { permissionMode: 'own' },
      userArgs: '--permission-mode bypassPermissions'
    })
    expect(grok).toBe('--permission-mode bypassPermissions')
  })
})

describe('custom terminal agent settings', () => {
  const baseEntry = {
    id: 'custom-terminal:alpha',
    label: 'Team Wrapper',
    command: '/opt/bin/my-agent',
    args: '--profile work',
    promptInjectionMode: 'flag-prompt-interactive' as const,
    env: { TEAM_PROFILE: 'work', REGION: 'eu' }
  }

  const upsert = (agent: CustomTerminalAgentUpsert): AgentLaunchSettingsMutation => ({
    type: 'custom-terminal-agent-upsert',
    agent
  })

  it('merges env patches, preserves env when omitted, and never projects env values', () => {
    const first = agentLaunchSettingsMutationUpdates(
      { customTerminalAgents: [] },
      upsert(baseEntry),
      'linux'
    )
    expect(first.customTerminalAgents).toEqual([
      {
        id: 'custom-terminal:alpha',
        label: 'Team Wrapper',
        command: '/opt/bin/my-agent',
        args: '--profile work',
        promptInjectionMode: 'flag-prompt-interactive',
        env: { TEAM_PROFILE: 'work', REGION: 'eu' }
      }
    ])

    const second = agentLaunchSettingsMutationUpdates(
      first,
      upsert({
        id: 'custom-terminal:alpha',
        label: 'Team Wrapper 2',
        command: '/opt/bin/my-agent',
        promptInjectionMode: 'flag-prompt-interactive'
      }),
      'linux'
    )
    expect(second.customTerminalAgents).toEqual([
      {
        id: 'custom-terminal:alpha',
        label: 'Team Wrapper 2',
        command: '/opt/bin/my-agent',
        promptInjectionMode: 'flag-prompt-interactive',
        env: { TEAM_PROFILE: 'work', REGION: 'eu' }
      }
    ])

    const third = agentLaunchSettingsMutationUpdates(
      second,
      upsert({
        id: 'custom-terminal:alpha',
        label: 'Team Wrapper 2',
        command: '/opt/bin/my-agent',
        promptInjectionMode: 'flag-prompt-interactive',
        env: { REGION: null, EXTRA: '1' }
      }),
      'linux'
    )
    expect(third.customTerminalAgents).toEqual([
      {
        id: 'custom-terminal:alpha',
        label: 'Team Wrapper 2',
        command: '/opt/bin/my-agent',
        promptInjectionMode: 'flag-prompt-interactive',
        env: { TEAM_PROFILE: 'work', EXTRA: '1' }
      }
    ])
    expect(projectAgentLaunchSettings(third, 'linux').customTerminalAgents).toEqual([
      {
        id: 'custom-terminal:alpha',
        label: 'Team Wrapper 2',
        command: '/opt/bin/my-agent',
        promptInjectionMode: 'flag-prompt-interactive',
        envNames: ['EXTRA', 'TEAM_PROFILE']
      }
    ])
  })

  it('rejects multi-token or shell commands, reserved env names and >50 presets without mutating input', () => {
    const input: AgentLaunchSettingsSource = { customTerminalAgents: [baseEntry] }
    for (const command of ['my-agent --flag', 'FOO=1 my-agent', 'my-agent | sh']) {
      expect(() =>
        agentLaunchSettingsMutationUpdates(
          input,
          upsert({
            id: 'custom-terminal:beta',
            label: 'Other',
            command,
            promptInjectionMode: 'argv'
          }),
          'linux'
        )
      ).toThrow('Move flags to Arguments')
    }
    expect(input.customTerminalAgents).toEqual([baseEntry])

    for (const name of ['ORCA_PANE_KEY', 'orca_custom']) {
      expect(() =>
        agentLaunchSettingsMutationUpdates(
          input,
          upsert({
            ...baseEntry,
            id: 'custom-terminal:beta',
            env: { [name]: 'x' }
          }),
          'linux'
        )
      ).toThrow('Environment variable names starting with ORCA_ are reserved.')
      expect(
        AgentLaunchSettingsMutationSchema.safeParse(
          upsert({
            ...baseEntry,
            id: 'custom-terminal:beta',
            env: { [name]: 'x' }
          })
        ).success
      ).toBe(false)
    }

    const full = Array.from({ length: 50 }, (_, index) => ({
      ...baseEntry,
      id: `custom-terminal:item${index}`
    }))
    expect(() =>
      agentLaunchSettingsMutationUpdates(
        { customTerminalAgents: full },
        upsert({ ...baseEntry, id: 'custom-terminal:one-too-many' }),
        'linux'
      )
    ).toThrow('At most 50 custom terminal agents are allowed.')
  })

  it('refuses __proto__ env names explicitly instead of dropping them and parses win32 paths', () => {
    const wire: unknown = JSON.parse(
      '{"type":"custom-terminal-agent-upsert","agent":{"id":"custom-terminal:alpha","label":"Proto","command":"/opt/bin/my-agent","promptInjectionMode":"argv","env":{"__proto__":"proto-val","TEAM_HOME":"/tmp"}}}'
    )
    expect(AgentLaunchSettingsMutationSchema.safeParse(wire).success).toBe(false)
    expect(() =>
      agentLaunchSettingsMutationUpdates(
        {},
        {
          type: 'custom-terminal-agent-upsert',
          agent: { ...baseEntry, env: { ['__proto__']: 'proto-val' } }
        },
        'linux'
      )
    ).toThrow('__proto__ is not allowed')

    const upper = agentLaunchSettingsMutationUpdates(
      {},
      { type: 'custom-terminal-agent-upsert', agent: { ...baseEntry, env: { __PROTO__: 'ok' } } },
      'linux'
    )
    expect(upper.customTerminalAgents?.[0]?.env?.__PROTO__).toBe('ok')

    const winNormalized = normalizeCustomTerminalAgents(
      [{ ...baseEntry, command: '".\\tools\\agent.exe"' }],
      'win32'
    )
    expect(winNormalized).toHaveLength(1)
    expect(winNormalized[0]?.command).toBe('".\\tools\\agent.exe"')
  })

  it('does not touch process.platform in browser contexts and resolves Windows via userAgent', () => {
    const originalProcess = globalThis.process
    try {
      // Simulate a browser global scope without process so accidental process.platform access throws.
      Object.defineProperty(globalThis, 'process', { value: undefined, configurable: true })
      vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })
      expect(normalizeCustomTerminalAgents([])).toEqual([])
      expect(projectCustomTerminalAgentSummaries(undefined)).toEqual([])
      const win = normalizeCustomTerminalAgents([
        { ...baseEntry, command: '".\\tools\\agent.exe"' }
      ])
      expect(win).toHaveLength(1)
      expect(win[0]?.command).toBe('".\\tools\\agent.exe"')
    } finally {
      Object.defineProperty(globalThis, 'process', { value: originalProcess, configurable: true })
      vi.unstubAllGlobals()
    }
  })

  it('deduplicates by id keeping first, drops non-custom ids, and removes idempotently', () => {
    const normalized = normalizeCustomTerminalAgents([
      { ...baseEntry, label: 'First' },
      { ...baseEntry, label: 'Duplicate' },
      { ...baseEntry, id: 'claude' },
      { ...baseEntry, id: 'not-prefixed' }
    ])
    expect(normalized).toEqual([
      expect.objectContaining({ id: 'custom-terminal:alpha', label: 'First' })
    ])

    const settings: AgentLaunchSettingsSource = { customTerminalAgents: normalized }
    const removed = agentLaunchSettingsMutationUpdates(
      settings,
      { type: 'custom-terminal-agent-remove', id: 'custom-terminal:alpha' },
      'linux'
    )
    expect(removed.customTerminalAgents).toEqual([])
    expect(
      agentLaunchSettingsMutationUpdates(
        settings,
        { type: 'custom-terminal-agent-remove', id: 'custom-terminal:missing' },
        'linux'
      ).customTerminalAgents
    ).toEqual(normalized)
  })
})
