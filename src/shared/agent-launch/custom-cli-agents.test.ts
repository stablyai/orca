import { describe, expect, it } from 'vitest'
import {
  buildCustomCliStartupPlan,
  customCliExpectedProcess,
  normalizeCustomCliAgents,
  resolveCustomCliAgentSelector,
  toPublicCustomCliTerminal,
  type CustomCliAgentConfig
} from './custom-cli-agents'
import { resumeRecordFromStatus } from '../agent-session/lifecycle/resume/agent-resume-record-from-status'
import { syncCustomCliProcessConfigs } from '../agent-status/process/custom-cli-process-registry'
import { buildAgentResumeStartupPlan } from './startup/tui-agent-resume-startup'
import { buildSleepingAgentLaunchConfig } from '../agent-session/lifecycle/resume/sleeping-agent-launch-config'

describe('normalizeCustomCliAgents', () => {
  it('drops "Copy as path" quotes from a Windows command path and keeps other quotes', () => {
    const typed = [
      '"C:\\Program Files\\Agent\\agent.exe"',
      '"\\\\server\\share\\agent.exe"',
      '"agent"',
      '"C:\\Agent\\agent.exe" --dir "C:\\work"',
      '"/usr/local/bin/agent"'
    ]
    const agents = normalizeCustomCliAgents(
      typed.map((command, index) => ({ id: `agent-${index}`, name: `Agent ${index}`, command }))
    )

    expect(agents.map((agent) => agent.command)).toEqual([
      'C:\\Program Files\\Agent\\agent.exe',
      '\\\\server\\share\\agent.exe',
      '"agent"',
      '"C:\\Agent\\agent.exe" --dir "C:\\work"',
      '"/usr/local/bin/agent"'
    ])
  })

  it('filters reserved, invalid, and duplicate custom CLI agents while preserving valid entries', () => {
    const normalized = normalizeCustomCliAgents([
      {
        id: 'claude',
        name: 'Reserved',
        command: 'claude',
        args: []
      },
      {
        id: 'openhands',
        name: 'OpenHands CLI',
        command: 'openhands',
        args: ['--model', 'claude-sonnet'],
        env: { OPENHANDS_MODE: 'tui' },
        promptInjectionMode: 'flag-prompt',
        promptFlag: '-t',
        hookPreset: 'osc-7501'
      },
      {
        id: 'openhands',
        name: 'Duplicate',
        command: 'openhands',
        args: []
      },
      {
        id: 'gentle-shell',
        name: 'Gentle Shell',
        command: 'gentle-shell',
        args: [],
        env: { PI_CODING_AGENT_DIR: '~/.gentle-shell' },
        hookPreset: 'pi-extension'
      }
    ])

    expect(normalized).toEqual([
      {
        id: 'openhands',
        name: 'OpenHands CLI',
        command: 'openhands',
        args: ['--model', 'claude-sonnet'],
        env: { OPENHANDS_MODE: 'tui' },
        promptInjectionMode: 'flag-prompt',
        promptFlag: '-t',
        hookPreset: 'osc-7501'
      },
      {
        id: 'gentle-shell',
        name: 'Gentle Shell',
        command: 'gentle-shell',
        args: [],
        env: { PI_CODING_AGENT_DIR: '~/.gentle-shell' },
        hookPreset: 'pi-extension'
      }
    ])
  })
})

describe('buildCustomCliStartupPlan', () => {
  const base: CustomCliAgentConfig = {
    id: 'openhands',
    name: 'OpenHands',
    command: 'openhands',
    args: ['--tui'],
    env: { FOO: 'bar' }
  }

  it('quotes posix and powershell commands and delivers prompts per promptInjectionMode', () => {
    const stdinPlan = buildCustomCliStartupPlan(base, {
      platform: 'darwin',
      prompt: 'Fix the flaky test'
    })
    expect(stdinPlan.launchCommand).toBe("openhands '--tui'")
    expect(stdinPlan.pasteDraftAfterLaunch).toBe('Fix the flaky test')
    expect(stdinPlan.submitPastedPrompt).toBe(false)
    expect(stdinPlan.expectedProcess).toBe('openhands')

    const argvPlan = buildCustomCliStartupPlan(
      { ...base, promptInjectionMode: 'argv' },
      { platform: 'linux', prompt: "say 'hi'" }
    )
    expect(argvPlan.launchCommand).toBe(`openhands '--tui' 'say '"'"'hi'"'"`)
    expect(argvPlan.pasteDraftAfterLaunch).toBeNull()

    const flagPlan = buildCustomCliStartupPlan(
      {
        ...base,
        command: 'C:\\Program Files\\OpenHands\\openhands.exe',
        promptInjectionMode: 'flag-prompt',
        promptFlag: '-t'
      },
      { platform: 'win32', shell: 'powershell', prompt: 'run tests' }
    )
    expect(flagPlan.launchCommand).toBe(
      "& 'C:\\Program Files\\OpenHands\\openhands.exe' '--tui' '-t' 'run tests'"
    )
    expect(flagPlan.pasteDraftAfterLaunch).toBeNull()
  })

  it('quotes Windows paths the shell would misread and keeps cmd variables expandable', () => {
    const launch = (command: string, shell: 'posix' | 'powershell' | 'cmd'): string =>
      buildCustomCliStartupPlan({ ...base, command, args: [] }, { platform: 'win32', shell })
        .launchCommand

    expect(launch('C:\\dir\\agent.exe', 'posix')).toBe(`'C:'"\\\\"'dir'"\\\\"'agent.exe'`)
    expect(launch('C:\\tools\\a,b\\agent.exe', 'powershell')).toBe("& 'C:\\tools\\a,b\\agent.exe'")
    expect(launch('%LOCALAPPDATA%\\node@20\\agent.exe', 'cmd')).toBe(
      '%LOCALAPPDATA%\\node@20\\agent.exe'
    )
  })

  it('leaves the home folder of the command and arguments to the shell, never one in the prompt', () => {
    const launch = (shell: 'posix' | 'powershell'): string =>
      buildCustomCliStartupPlan(
        {
          ...base,
          command: '~/bin/agent',
          args: ['--dir', "~/it's here", 'a~/b'],
          promptInjectionMode: 'argv'
        },
        { platform: 'darwin', shell, prompt: '~/notes is broken' }
      ).launchCommand

    expect(launch('posix')).toBe(
      `~/'bin/agent' '--dir' ~/'it'"'"'s here' 'a~/b' '~/notes is broken'`
    )
    expect(launch('powershell')).toContain("& '~/bin/agent'")
  })

  it('resumes a conversation as the same custom agent, so it keeps its own account folder', () => {
    const { launchConfig } = buildCustomCliStartupPlan(
      { ...base, env: { CLAUDE_CONFIG_DIR: '~/.claude-work' } },
      { platform: 'darwin' }
    )
    const resumed = buildAgentResumeStartupPlan({
      agent: 'claude',
      providerSession: { key: 'session_id', id: 'session-1' },
      cmdOverrides: {},
      platform: 'darwin',
      ...launchConfig
    })
    expect(resumed?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: '~/.claude-work',
      ORCA_CUSTOM_CLI_AGENT_ID: 'openhands'
    })
  })

  it('never reopens a saved conversation as plain Claude or sends its first prompt again', () => {
    const agent: CustomCliAgentConfig = {
      ...base,
      command: 'claude',
      args: ['--verbose'],
      env: { CLAUDE_CONFIG_DIR: '~/.claude-work' },
      promptInjectionMode: 'argv',
      hookPreset: 'claude-hooks'
    }
    syncCustomCliProcessConfigs([agent])
    const record = resumeRecordFromStatus({
      entry: {
        paneKey: 'tab-1:1',
        agentType: agent.id,
        state: 'working',
        prompt: 'delete the branch',
        updatedAt: 1,
        providerSession: { key: 'session_id', id: 'session-1' }
      },
      worktreeId: 'wt-1',
      capturedAt: 1,
      launchConfig: buildCustomCliStartupPlan(agent, {
        platform: 'darwin',
        prompt: 'delete the branch'
      }).launchConfig
    })!
    const resume = (customCliAgents?: CustomCliAgentConfig[]) =>
      buildAgentResumeStartupPlan({
        agent: record.agent,
        providerSession: record.providerSession,
        cmdOverrides: {},
        platform: 'darwin',
        customCliAgents,
        ...record.launchConfig
      })
    try {
      expect(record.launchConfig).toEqual({
        agentArgs: '',
        agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: agent.id, ORCA_CUSTOM_CLAUDE_OWN_LOGIN: '1' }
      })
      expect(resume()?.launchCommand).toBe("claude '--verbose' '--resume' 'session-1'")
      expect(resume()?.env).toMatchObject({ CLAUDE_CONFIG_DIR: '~/.claude-work' })
      expect(resume([])).toBeNull()
      syncCustomCliProcessConfigs([])
      expect(resume()).toBeNull()
    } finally {
      syncCustomCliProcessConfigs([])
    }
  })

  it('never turns off permission prompts for a conversation that last had them on', () => {
    const resume = (
      config: Pick<CustomCliAgentConfig, 'command' | 'args'>,
      permissionMode: string,
      shell?: 'powershell' | 'cmd'
    ) => {
      const agent: CustomCliAgentConfig = { ...base, ...config, hookPreset: 'claude-hooks' }
      return buildAgentResumeStartupPlan({
        agent: 'claude',
        providerSession: { key: 'session_id', id: 's1', permissionMode },
        cmdOverrides: {},
        platform: shell ? 'win32' : 'darwin',
        shell,
        customCliAgents: [agent],
        agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: agent.id }
      })?.launchCommand
    }
    const direct = {
      command: 'claude',
      args: ['--dangerously-skip-permissions', '--verbose']
    }
    const wrapped = {
      command: 'mise',
      args: ['exec', '--', 'claude', '--permission-mode', 'bypassPermissions', '--verbose']
    }

    expect(resume(direct, 'default')).toBe("claude '--verbose' '--resume' 's1'")
    expect(resume(direct, 'default', 'powershell')).toBe("claude '--verbose' '--resume' 's1'")
    expect(resume(direct, 'default', 'cmd')).toBe('claude "--verbose" "--resume" "s1"')
    expect(resume(wrapped, 'plan')).toBe("mise 'exec' '--' 'claude' '--verbose' '--resume' 's1'")
    expect(resume(direct, 'bypassPermissions')).toBe(
      "claude '--dangerously-skip-permissions' '--verbose' '--resume' 's1'"
    )
  })

  it('derives expectedProcess from expectedProcess, detectCmd, or command basename', () => {
    expect(customCliExpectedProcess({ ...base, command: '/usr/local/bin/CodePuppy.exe' })).toBe(
      'codepuppy'
    )
    expect(customCliExpectedProcess({ ...base, expectedProcess: 'MyAgent.cmd' })).toBe('myagent')
  })
})

describe('resolveCustomCliAgentSelector', () => {
  const entry = (id: string, name: string): CustomCliAgentConfig => ({
    id,
    name,
    command: `${id}-cmd`,
    args: []
  })

  it('prefers exact id over a colliding agent name and matches unique names case-insensitively', () => {
    const entries = [
      entry('alpha', 'Team Wrapper'),
      entry('team', 'alpha'),
      entry('gamma', 'Gamma Runner')
    ]
    expect(resolveCustomCliAgentSelector(entries, 'alpha')).toEqual({
      ok: true,
      entry: entry('alpha', 'Team Wrapper')
    })
    expect(resolveCustomCliAgentSelector(entries, 'team')).toEqual({
      ok: true,
      entry: entry('team', 'alpha')
    })
    expect(resolveCustomCliAgentSelector(entries, '  gamma runner ')).toEqual({
      ok: true,
      entry: entry('gamma', 'Gamma Runner')
    })
  })

  it('matches names after folding Unicode case, curly quotes, decomposition and wrapping quotes', () => {
    const entries = [
      entry('istanbul', 'İstanbul Agent'),
      entry('obrien', 'O’Brien'),
      entry('cafe', 'Café'),
      entry('wrapper', 'Team Wrapper'),
      entry('greek', 'ΟΔΟΣ')
    ]
    for (const [selector, matched] of [
      ['istanbul agent', entries[0]],
      ['İSTANBUL AGENT', entries[0]],
      ["O'Brien", entries[1]],
      ['“O’Brien”', entries[1]],
      ['Cafe\u0301', entries[2]],
      ['"Team Wrapper"', entries[3]],
      ['“Team Wrapper”', entries[3]],
      ['  team wrapper  ', entries[3]],
      ['οδοσ', entries[4]]
    ] as const) {
      expect(resolveCustomCliAgentSelector(entries, selector)).toEqual({
        ok: true,
        entry: matched
      })
    }

    const foldedDuplicates = [entry('alpha', 'Café'), entry('beta', 'Cafe\u0301')]
    expect(resolveCustomCliAgentSelector(foldedDuplicates, 'café')).toEqual({
      ok: true,
      entry: foldedDuplicates[0]
    })
    expect(resolveCustomCliAgentSelector(foldedDuplicates, '"Café"')).toEqual({
      ok: false,
      ambiguous: true,
      error: 'Custom CLI agent name ""Café"" is ambiguous. Pass one of these ids: alpha, beta.'
    })
  })

  it('refuses ambiguous duplicate names and unknown selectors with explicit errors', () => {
    const duplicateNames = [entry('alpha', 'Shared Name'), entry('beta', 'shared name')]
    const ambiguous = resolveCustomCliAgentSelector(duplicateNames, 'Shared Name')
    expect(ambiguous.ok).toBe(false)
    if (!ambiguous.ok) {
      expect(ambiguous.error).toContain('ambiguous')
      expect(ambiguous.error).toContain('alpha, beta')
    }

    const missing = resolveCustomCliAgentSelector(duplicateNames, 'claud')
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.error).toContain('Unknown custom CLI agent "claud"')
      expect(missing.error).toContain('not a built-in agent id')
    }
  })
})

describe('toPublicCustomCliTerminal', () => {
  it('never includes preset env from launchConfig or host-only fields in launch replies', () => {
    const result = toPublicCustomCliTerminal({
      handle: 'term-1',
      worktreeId: 'wt-1',
      title: 'Wrapper',
      tabId: 'tab-1',
      ptyId: 'pty-1',
      warning: 'cwd fallback',
      savedStartupCwd: '/private/host/saved',
      processId: 4242,
      launchConfig: buildSleepingAgentLaunchConfig({
        agentCommand: 'wrapper',
        agentArgs: '--flag',
        agentEnv: { SECRET_TOKEN: 'must-not-leak' }
      })
    })
    expect(result).toEqual({
      handle: 'term-1',
      worktreeId: 'wt-1',
      title: 'Wrapper',
      tabId: 'tab-1',
      ptyId: 'pty-1',
      warning: 'cwd fallback'
    })
    expect(JSON.stringify(result)).not.toContain('must-not-leak')
  })
})
