import { describe, expect, it } from 'vitest'
import { buildAgentResumeStartupPlan } from '#shared/agent-launch/startup/tui-agent-resume-startup'
import { buildAgentStartupPlan } from '../../../shared/agent-launch/startup/tui-agent-startup'
import { parseResumeInvocations } from './resume-invocations'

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

describe('parseResumeInvocations for Claude and CodeBuddy --fork-session and --session-id', () => {
  it('treats --fork-session without --session-id as a new conversation', () => {
    expect(targets('claude --resume sess-1 --fork-session')).toEqual([])
    expect(targets('claude --continue --fork-session')).toEqual([])
    expect(targets('claude --fork-session --resume sess-1')).toEqual([])
  })

  it('targets --session-id instead of the resumed source when forking', () => {
    expect(targets('claude --resume sess-1 --fork-session --session-id sess-2')).toEqual([
      { provider: 'claude', target: 'sess-2' }
    ])
    expect(targets('claude --resume sess-1 --fork-session --session-id=sess-2')).toEqual([
      { provider: 'claude', target: 'sess-2' }
    ])
    expect(targets('claude --continue --fork-session --session-id sess-2')).toEqual([
      { provider: 'claude', target: 'sess-2' }
    ])
    expect(targets('codebuddy --resume sess-1 --fork-session --session-id sess-2')).toEqual([
      { provider: 'codebuddy', target: 'sess-2' }
    ])
  })

  it('treats a CodeBuddy fork without a --resume ID as a new conversation', () => {
    expect(targets('codebuddy --continue --fork-session --session-id=sess-2')).toEqual([])
    expect(targets('codebuddy --session-id sess-2 --fork-session')).toEqual([])
  })

  it('targets standalone --session-id invocations', () => {
    expect(targets('claude --session-id sess-2')).toEqual([
      { provider: 'claude', target: 'sess-2' }
    ])
    expect(targets('codebuddy --session-id sess-2')).toEqual([
      { provider: 'codebuddy', target: 'sess-2' }
    ])
    expect(targets('codebuddy -r sess-1 --session-id sess-2')).toEqual([
      { provider: 'codebuddy', target: 'sess-2' }
    ])
  })
})

describe('parseResumeInvocations through package runners', () => {
  it.each([
    ['npm exec -- claude --resume sess-1', 'claude', 'sess-1'],
    ['npm x -- claude --resume sess-1', 'claude', 'sess-1'],
    ['pnpm exec claude --resume sess-1', 'claude', 'sess-1'],
    ['yarn exec copilot --resume sess-1', 'copilot', 'sess-1'],
    ['yarn dlx kimi --session sess-1', 'kimi', 'sess-1'],
    ['bun x copilot --resume sess-1', 'copilot', 'sess-1'],
    ['pnpx claude --resume sess-1', 'claude', 'sess-1'],
    ['npx --package @anthropic-ai/claude-code claude --resume sess-1', 'claude', 'sess-1'],
    ['npm exec --package @anthropic-ai/claude-code -- claude --resume sess-1', 'claude', 'sess-1'],
    ['npx -p @anthropic-ai/claude-code claude --resume sess-1', 'claude', 'sess-1'],
    ['bunx --package @anthropic-ai/claude-code claude --resume sess-1', 'claude', 'sess-1'],
    ['yarn dlx -p @moonshot-ai/kimi-cli kimi --session sess-1', 'kimi', 'sess-1'],
    ['pnx claude --resume sess-1', 'claude', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })
})

describe('parseResumeInvocations through process wrappers', () => {
  it.each([
    ['timeout 30 claude --resume sess-1', 'claude', 'sess-1'],
    ['timeout -s KILL 30 claude --resume sess-1', 'claude', 'sess-1'],
    ['timeout --kill-after=5 30 claude --resume sess-1', 'claude', 'sess-1'],
    ['timeout 30 npm exec -- claude --resume sess-1', 'claude', 'sess-1'],
    ['nice -n 10 claude --resume sess-1', 'claude', 'sess-1'],
    ['nice claude --resume sess-1', 'claude', 'sess-1'],
    ['setsid -f claude --resume sess-1', 'claude', 'sess-1'],
    ['setsid claude --resume sess-1', 'claude', 'sess-1'],
    ['time -f %e claude --resume sess-1', 'claude', 'sess-1'],
    ['exec -a agent claude --resume sess-1', 'claude', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })

  it('does not skip past the wrapped program', () => {
    expect(targets('timeout 30 echo claude --resume sess-1')).toEqual([])
    expect(targets('nice -n 10 echo claude --resume sess-1')).toEqual([])
  })
})

describe('parseResumeInvocations through shell grouping, negation, and sudo flags', () => {
  it.each([
    ['(claude --resume sess-1)', 'claude', 'sess-1'],
    ['(cd /repo && claude --resume sess-1)', 'claude', 'sess-1'],
    ['(cd /repo) && claude --resume sess-1', 'claude', 'sess-1'],
    ['echo $(claude --resume sess-1)', 'claude', 'sess-1'],
    ['echo $(cd /repo && claude --resume sess-1)', 'claude', 'sess-1'],
    ['echo $(claude --resume sess-1', 'claude', 'sess-1'],
    ['echo \\\\$(claude --resume sess-1)', 'claude', 'sess-1'],
    ['claude --append-system-prompt \\(test\\) --resume sess-1', 'claude', 'sess-1'],
    ['claude --append-system-prompt $(pwd) --resume sess-1', 'claude', 'sess-1'],
    ['claude --append-system-prompt (Get-Content p.md) --resume sess-1', 'claude', 'sess-1'],
    ['claude -p :) --resume sess-1', 'claude', 'sess-1'],
    ['claude -p :( --resume sess-1', 'claude', 'sess-1'],
    ['claude -p #123 --resume sess-1', 'claude', 'sess-1'],
    ['echo ok # (note)\n(claude --resume sess-1)', 'claude', 'sess-1'],
    ['FOO=$(pwd) claude --resume sess-1', 'claude', 'sess-1'],
    ['{ claude --resume sess-1; }', 'claude', 'sess-1'],
    ['! claude --resume sess-1', 'claude', 'sess-1'],
    ['time ! claude --resume sess-1', 'claude', 'sess-1'],
    ['time -p ! claude --resume sess-1', 'claude', 'sess-1'],
    ['time { claude --resume sess-1; }', 'claude', 'sess-1'],
    ['sudo -D /repo claude --resume sess-1', 'claude', 'sess-1'],
    ['sudo --chdir /repo -h host -T 30 -R /srv -C 3 claude --resume sess-1', 'claude', 'sess-1'],
    ['sudo -p "pw: " -r role -t type -U dev claude --resume sess-1', 'claude', 'sess-1'],
    ['sudo -E claude --resume sess-1', 'claude', 'sess-1'],
    ['sudo --preserve-env claude --resume sess-1', 'claude', 'sess-1'],
    ['claude --resume "sess-(1)"', 'claude', 'sess-(1)'],
    ["claude --resume 'sess-(1)'", 'claude', 'sess-(1)']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })

  it('keeps quoted parentheses inside arguments and does not skip past wrapped programs', () => {
    expect(targets('echo "use (claude --resume sess-1)"')).toEqual([])
    expect(targets('echo $(pwd) claude --resume sess-1')).toEqual([])
    expect(targets('echo $(printf %s $(pwd)) claude --resume sess-1')).toEqual([])
    expect(targets('echo $((1 + (2 * 3))) claude --resume sess-1')).toEqual([])
    expect(targets('echo \\$\\(claude --resume sess-1\\)')).toEqual([])
    expect(targets('(echo claude --resume sess-1)')).toEqual([])
    expect(targets('{ echo claude --resume sess-1; }')).toEqual([])
    expect(targets('! echo claude --resume sess-1')).toEqual([])
    expect(targets('sudo -D /repo echo claude --resume sess-1')).toEqual([])
    expect(targets('sudo ! claude --resume sess-1')).toEqual([])
    expect(targets('"!" claude --resume sess-1')).toEqual([])
    expect(targets('echo ok # (claude --resume sess-1)')).toEqual([])
    expect(targets('echo ok # $(claude --resume sess-1)')).toEqual([])
  })

  it('keeps the command index of an outer command that contains a nested one', () => {
    expect(parseResumeInvocations('claude --append-system-prompt $(cat p.md) --continue')).toEqual([
      expect.objectContaining({ commandIndex: 0 })
    ])
  })
})

describe('parseResumeInvocations for an Orca-launched Muse resume', () => {
  it.each([null, '--yolo'])('finds the session behind launch flags (%s)', (agentArgs) => {
    const id = '019a1b2c-1111-7222-8333-444455556666'
    for (const platform of ['linux', 'win32'] as const) {
      const plan = buildAgentResumeStartupPlan({
        agent: 'muse',
        providerSession: { key: 'session_id', id },
        cmdOverrides: {},
        agentArgs,
        platform
      })
      if (!plan) {
        throw new Error(`no resume plan for muse on ${platform}`)
      }
      expect(targets(plan.launchCommand)).toEqual([{ provider: 'muse', target: id }])
    }
  })
})
