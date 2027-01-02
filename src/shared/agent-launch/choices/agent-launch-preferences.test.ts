import { describe, expect, it } from 'vitest'
import { toAgentLaunchPreferences, toTerminalSessionOptionValues } from './agent-launch-preferences'
import {
  agentLaunchSettingsMutationUpdates,
  type AgentLaunchSettingsMutation,
  type AgentLaunchSettingsSource
} from './agent-launch-settings'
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

  it("sends Don't ask to a Claude terminal, and falls back to Ask for agents without the flag", () => {
    expect(toTerminalSessionOptionValues({ permissionMode: 'dont-ask' }, 'claude')).toEqual({
      permissionMode: 'dont-ask'
    })
    expect(toAgentLaunchPreferences({ permissionMode: 'dont-ask' }, 'claude')).toEqual({
      mode: 'dont-ask'
    })
    expect(toTerminalSessionOptionValues({ permissionMode: 'dont-ask' }, 'codex')).toEqual({
      permissionMode: 'ask'
    })
    expect(toAgentLaunchPreferences({ permissionMode: 'dont-ask' }, 'codex')).toEqual({
      mode: 'ask'
    })
  })
})

// Why: an agent set to Ask on purpose must not gain full access when the all-agents default changes.
it('keeps an explicit Ask that matched the previous all-agents permission', () => {
  const stored: AgentLaunchSettingsSource = {
    agentPermissionDefault: 'ask',
    agentPermissionOverrides: {},
    agentLaunchChoices: {},
    agentDefaultArgs: { codex: '--search' }
  }
  const withExplicitAsk = {
    ...stored,
    ...agentLaunchSettingsMutationUpdates(
      stored,
      { type: 'launch-choices', agent: 'codex', patch: { permissionMode: 'ask' } },
      'linux'
    )
  }
  const settings = {
    ...withExplicitAsk,
    ...agentLaunchSettingsMutationUpdates(
      withExplicitAsk,
      { type: 'permission', choice: 'full-access' },
      'linux'
    )
  }

  expect(resolveTuiAgentLaunchArgs('codex', settings)).toBe(
    '-a on-request -s read-only -c approvals_reviewer=user --search'
  )
})

// Why: pinning it would keep Codex without its Ask flags after all agents change to Ask.
it('does not pin a permission the agent lacks when it matches the all-agents one', () => {
  const updates = agentLaunchSettingsMutationUpdates(
    { agentPermissionDefault: 'accept-edits', agentPermissionOverrides: {} },
    { type: 'launch-choices', agent: 'codex', patch: { permissionMode: 'accept-edits' } },
    'linux'
  )

  expect(updates.agentPermissionOverrides?.codex).toBeUndefined()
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
