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

describe('parseResumeInvocations for qwen-code', () => {
  const uuid = '0b6f3c1e-2d4a-4f8b-9c7e-1a2b3c4d5e6f'

  it.each([
    [`qwen --resume ${uuid}`, [{ provider: 'qwen-code', target: uuid }]],
    [`qwen -r ${uuid}`, [{ provider: 'qwen-code', target: uuid }]],
    [`qwen --resume=${uuid}`, [{ provider: 'qwen-code', target: uuid }]],
    ['qwen --continue', [{ provider: 'qwen-code', target: null }]],
    ['qwen -c', [{ provider: 'qwen-code', target: null }]],
    ['qwen --resume "release notes"', [{ provider: 'qwen-code', target: null }]],
    [`qwen -r ${uuid} --fork-session`, []],
    ['qwen --acp', []]
  ])('reads `%s`', (command, expected) => {
    expect(targets(command)).toEqual(expected)
  })
})

describe('parseResumeInvocations for hermes', () => {
  const uuid = '0b6f3c1e-2d4a-4f8b-9c7e-1a2b3c4d5e6f'
  const otherUuid = '11111111-2222-4333-8444-555555555555'
  const localId = `local-${'a1b2c3d4'.repeat(8)}`

  it.each([
    [`hermes -r${uuid}`, [{ provider: 'hermes', target: uuid }]],
    [
      'hermes -r 20251213_101500_a1b2c3',
      [{ provider: 'hermes', target: '20251213_101500_a1b2c3' }]
    ],
    [`hermes -r ${localId}`, [{ provider: 'hermes', target: localId }]],
    [
      'hermes -r cron_job-1_20251213_101500',
      [{ provider: 'hermes', target: 'cron_job-1_20251213_101500' }]
    ],
    ['hermes --continue="Fix login bug"', [{ provider: 'hermes', target: null }]],
    ['hermes --co', [{ provider: 'hermes', target: null }]],
    ['hermes -wc', [{ provider: 'hermes', target: null }]],
    ['hermes chat -r "Fix login bug"', [{ provider: 'hermes', target: null }]],
    ['hermes -- chat -r "Fix login bug"', [{ provider: 'hermes', target: null }]],
    ['hermes --res="Fix login bug"', [{ provider: 'hermes', target: null }]],
    ['hermes -wr"Fix\nlogin bug"', [{ provider: 'hermes', target: null }]],
    ['hermes.exe --resume latest', [{ provider: 'hermes', target: null }]],
    ['hermes -r local-0123456789abcdef', [{ provider: 'hermes', target: null }]],
    ['hermes -r cron_release', [{ provider: 'hermes', target: null }]],
    [`hermes -r ${otherUuid} -p work notes`, [{ provider: 'hermes', target: null }]],
    [`hermes -r ${otherUuid} -r ${uuid}`, [{ provider: 'hermes', target: uuid }]],
    [`hermes -r ${otherUuid} --resum "Fix login bug"`, [{ provider: 'hermes', target: null }]]
  ])('reads `%s`', (command, expected) => {
    expect(targets(command)).toEqual(expected)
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

describe('parseResumeInvocations CLI command aliases', () => {
  it.each([
    ['dsh-tui --backend=dsh --resume sess-1', 'dsh', 'sess-1'],
    ['dsh-tui.exe --backend=dsh --resume sess-1', 'dsh', 'sess-1'],
    ['dst --resume sess-1', 'dsh', 'sess-1'],
    ['kimi-code --session sess-1', 'kimi', 'sess-1'],
    ['cbc --resume sess-1', 'codebuddy', 'sess-1'],
    ['qodercn --resume sess-1', 'qoder-cn', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })
})

// Kilo and MiMo are OpenCode 1.x forks: a chat and a terminal share one session store.
describe('parseResumeInvocations for Kilo Code and MiMo Code', () => {
  it.each([
    ['kilo --session sess-1', [{ provider: 'kilo', target: 'sess-1' }]],
    ['kilo -s sess-1', [{ provider: 'kilo', target: 'sess-1' }]],
    ['kilo --session=sess-1', [{ provider: 'kilo', target: 'sess-1' }]],
    ['kilo --continue', [{ provider: 'kilo', target: null }]],
    ['kilo -c', [{ provider: 'kilo', target: null }]],
    ['kilo -s sess-1 --fork', []],
    ['kilo acp', []],
    ['mimo -s sess-1', [{ provider: 'mimo-code', target: 'sess-1' }]],
    ['mimo acp', []]
  ])('reads `%s`', (command, expected) => {
    expect(targets(command)).toEqual(expected)
  })
})
