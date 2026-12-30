import { describe, expect, it } from 'vitest'
import {
  buildCustomCliStartupPlan,
  customCliExpectedProcess,
  normalizeCustomCliAgents,
  type CustomCliAgentConfig
} from './custom-cli-agents'

describe('normalizeCustomCliAgents', () => {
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

  it('quotes command heads with shell-special characters, leading dashes, or backslashes on posix', () => {
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: '@agent', args: [] },
        { platform: 'win32', shell: 'powershell' }
      ).launchCommand
    ).toBe("& '@agent'")
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: 'C:\\tools\\a,b\\agent.exe', args: [] },
        { platform: 'win32', shell: 'powershell' }
      ).launchCommand
    ).toBe("& 'C:\\tools\\a,b\\agent.exe'")
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: 'a%PATH%b', args: [] },
        { platform: 'win32', shell: 'cmd' }
      ).launchCommand
    ).toBe('"a"^%"PATH"^%"b"')
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: 'a=b', args: [] },
        { platform: 'linux', shell: 'posix' }
      ).launchCommand
    ).toBe("'a=b'")
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: 'C:\\dir\\agent.exe', args: [] },
        { platform: 'linux', shell: 'posix' }
      ).launchCommand
    ).toBe(`'C:'"\\\\"'dir'"\\\\"'agent.exe'`)
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: '-agent', args: [] },
        { platform: 'linux', shell: 'posix' }
      ).launchCommand
    ).toBe("'-agent'")
    expect(
      buildCustomCliStartupPlan(
        { ...base, command: 'C:\\dir\\agent.exe', args: [] },
        { platform: 'win32', shell: 'powershell' }
      ).launchCommand
    ).toBe('C:\\dir\\agent.exe')
  })

  it('derives expectedProcess from expectedProcess, detectCmd, or command basename', () => {
    expect(customCliExpectedProcess({ ...base, command: '/usr/local/bin/CodePuppy.exe' })).toBe(
      'codepuppy'
    )
    expect(customCliExpectedProcess({ ...base, expectedProcess: 'MyAgent.cmd' })).toBe('myagent')
  })
})
