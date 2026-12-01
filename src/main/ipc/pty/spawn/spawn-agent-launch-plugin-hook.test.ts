import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPluginHookRunner } from '../../../plugins/hooks/plugin-hook-dispatch'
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
    runnerReturning((payload) => ({ ...payload, argv: ['claude', ...TRICKY] }))
    const launched = await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'claude --x' },
      undefined,
      () => 'powershell'
    )
    expect(launched.command).toBe(`& 'claude' 'it''s a "quoted" arg' 'two  spaces' '$HOME;rm'`)
  })

  it('tells the hook the shell and offers argv only for a plain command', async () => {
    const seen = runnerReturning((payload) => payload)
    await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: "claude --model 'a b'" },
      undefined,
      () => 'powershell'
    )
    await applyAgentLaunchPluginHook(
      { launchAgent: 'claude', command: 'FOO=1 claude; echo done' },
      undefined,
      () => 'posix'
    )
    expect(seen[0]).toMatchObject({ shell: 'powershell', argv: ['claude', '--model', 'a b'] })
    expect(seen[1]).toMatchObject({ shell: 'posix' })
    expect(seen[1]).not.toHaveProperty('argv')
  })
})
