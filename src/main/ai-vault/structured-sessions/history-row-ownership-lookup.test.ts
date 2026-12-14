import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../../shared/agent-launch/startup/tui-agent-startup'
import { parseResumeInvocations } from './history-row-ownership-lookup'

const targets = (command: string) =>
  parseResumeInvocations(command).map(({ provider, target }) => ({ provider, target }))

describe('parseResumeInvocations at the `--` terminator', () => {
  it.each([
    ['codex', 'resume'],
    ['claude', '--continue'],
    ['grok', '-c'],
    ['devin', '--resume']
  ] as const)('reads an Orca-launched %s prompt %s as the prompt', (agent, prompt) => {
    for (const shell of ['posix', 'powershell', 'cmd'] as const) {
      const plan = buildAgentStartupPlan({
        agent,
        prompt,
        cmdOverrides: {},
        platform: shell === 'posix' ? 'linux' : 'win32',
        shell
      })
      if (!plan) {
        throw new Error(`no startup plan for ${agent} on ${shell}`)
      }
      expect(targets(plan.launchCommand)).toEqual([])
    }
  })

  it('keeps a targeted resume when the prompt after `--` names a target-less flag', () => {
    expect(targets('claude --resume sess-1 -- -c')).toEqual([
      { provider: 'claude', target: 'sess-1' }
    ])
  })

  it('reads a `--` that a required-value option consumes as that value', () => {
    expect(targets('claude --append-system-prompt -- --resume sess-1')).toEqual([
      { provider: 'claude', target: 'sess-1' }
    ])
  })
})

describe('parseResumeInvocations through common process wrappers', () => {
  it.each([
    'ionice -c 3 claude --resume sess-1',
    'stdbuf -oL claude --resume sess-1',
    'taskset -c 0-3 claude --resume sess-1',
    'chrt -f 50 claude --resume sess-1',
    'flock /tmp/orca.lock claude --resume sess-1'
  ])('finds the resumed agent in %s', (command) => {
    expect(targets(command)).toEqual([{ provider: 'claude', target: 'sess-1' }])
  })
})
