import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { LAUNCH_ARGV_MAX_ENTRIES } from '../../../../shared/plugins/events/plugin-hook-payloads'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
import { resolveLaunchHookShell } from './agent-launch-hook-shell'
import { applyAgentLaunchPluginHook } from './spawn-agent-launch-plugin-hook'

vi.mock('../../../ai-vault/structured-sessions/structured-session-ownership', () => ({
  assertLegacyAiVaultResumeCommandAllowed: async () => undefined
}))

const TRICKY = ['it\'s a "quoted" arg', 'two  spaces', '$HOME;rm']

type LaunchPayload = Record<string, unknown>

function runnerReturning(change: (payload: LaunchPayload) => LaunchPayload) {
  const seen: LaunchPayload[] = []
  setPluginHookRunner({
    wants: () => true,
    run: async (_event, payload) => {
      const launch = z.record(z.string(), z.unknown()).parse(payload)
      seen.push(launch)
      return { kind: 'continue', payload: change(launch) }
    }
  })
  return seen
}

afterEach(() => setPluginHookRunner(null))

describe('agent.launch.before argv', () => {
  it('quotes a returned argv for POSIX so sh receives each argument unchanged', async () => {
    runnerReturning((payload) => ({ ...payload, argv: ['printf', '%s|', ...TRICKY] }))
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --x' },
      undefined,
      () => 'posix'
    )
    expect(execFileSync('sh', ['-c', launched.command]).toString()).toBe(`${TRICKY.join('|')}|`)
  })

  it('quotes a returned argv for PowerShell by doubling single quotes', async () => {
    runnerReturning((payload) => ({
      ...payload,
      argv: ['claude', "it's a b", 'two  spaces', '$HOME;rm']
    }))
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --x' },
      undefined,
      () => 'powershell'
    )
    expect(launched.command).toBe(`& 'claude' 'it''s a b' 'two  spaces' '$HOME;rm'`)
  })

  it('tells the hook the shell and offers argv only for a plain command', async () => {
    const seen = runnerReturning((payload) => payload)
    await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --model=opus -p hi' },
      undefined,
      () => 'powershell'
    )
    await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'FOO=1 claude; echo done' },
      undefined,
      () => 'posix'
    )
    expect(seen[0]).toMatchObject({
      shell: 'powershell',
      argv: ['claude', '--model=opus', '-p', 'hi']
    })
    expect(seen[1]).toMatchObject({ shell: 'posix' })
    expect(seen[1]).not.toHaveProperty('argv')
  })

  it('offers no argv unless every word is plain, so quoting is never parsed', async () => {
    const seen = runnerReturning((payload) => payload)
    const commands = [
      'claude "$HOME"',
      'claude "x\\"\'$HOME\'"',
      'claude *.md',
      "claude 'a b'",
      'FOO=1 claude',
      'claude\necho done',
      'claude\r\necho done',
      'claude\techo',
      'claude  --x',
      'claude \0--x'
    ]
    for (const command of commands) {
      await applyAgentLaunchPluginHook({ launchAgent: 'claude', command }, undefined, () => 'posix')
    }
    expect(seen.map((payload) => 'argv' in payload)).toEqual(commands.map(() => false))
  })

  it('does not predict a shell when a managed SSH login shell may replace it on Windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv(ORCAD_MANAGED_ACTIVATION_ROOT_ENV, 'C:\\orcad')
    vi.stubEnv('COMSPEC', 'C:\\Windows\\System32\\cmd.exe')
    try {
      expect(resolveLaunchHookShell({})).toBe('unknown')
    } finally {
      vi.unstubAllEnvs()
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('ignores a returned PowerShell argv holding a double quote and keeps the command', async () => {
    runnerReturning((payload) => ({ ...payload, argv: ['claude', 'say "hi"'] }))
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --x' },
      undefined,
      () => 'powershell'
    )
    expect(launched.command).toBe('claude --x')
  })

  it('ignores a returned PowerShell argv holding an empty element and keeps the command', async () => {
    runnerReturning((payload) => ({
      ...payload,
      argv: ['claude', '--system-prompt', '', '--verbose']
    }))
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --x' },
      undefined,
      () => 'powershell'
    )
    expect(launched.command).toBe('claude --x')
  })

  it('offers no argv above the schema limit so plugin changes are not discarded', async () => {
    const seen = runnerReturning((payload) => ({ ...payload, command: 'claude --y' }))
    const many = `claude ${Array.from({ length: LAUNCH_ARGV_MAX_ENTRIES }, () => 'a').join(' ')}`
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: many },
      undefined,
      () => 'posix'
    )
    expect(seen[0]).not.toHaveProperty('argv')
    expect(launched.command).toBe('claude --y')
  })

  it('reports shell unknown for an SSH launch and never requotes a returned argv', async () => {
    expect(resolveLaunchHookShell({ connectionId: 'ssh-host' })).toBe('unknown')
    const seen = runnerReturning((payload) => ({ ...payload, argv: ['other', 'x y'] }))
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --x', connectionId: 'ssh-host' },
      undefined,
      () => 'unknown'
    )
    expect(seen[0]).toMatchObject({ shell: 'unknown' })
    expect(seen[0]).not.toHaveProperty('argv')
    expect(launched.command).toBe('claude --x')
  })
})
