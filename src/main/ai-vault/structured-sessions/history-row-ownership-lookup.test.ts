import { describe, expect, it } from 'vitest'
import { buildAgentStartupPlan } from '../../../shared/agent-launch/startup/tui-agent-startup'
import type { StructuredAgentId } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredProviderSessionOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import { resumesOwnedSession } from './history-row-ownership-lookup'
import { parseResumeInvocations } from './resume-invocations'

const targets = (command: string) =>
  parseResumeInvocations(command).map(({ provider, target }) => ({ provider, target }))

function ownedSession(
  provider: StructuredAgentId,
  providerSessionId: string
): StructuredProviderSessionOwnership {
  return {
    sessionId: 'chat-1',
    workspaceId: 'wt-1',
    provider,
    providerSessionId,
    wslDistro: null,
    leaseNeverAcquired: false,
    ownerObservation: {
      claimStatus: 'released',
      handoffStage: null,
      handoffOperationId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      provenHandleLinkId: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      deathEvidence: null,
      unreconciled: false
    },
    role: 'head',
    key: { family: provider, id: providerSessionId, home: null }
  }
}

const resumesOwned = (command: string, owned: StructuredProviderSessionOwnership) =>
  parseResumeInvocations(command).some((invocation) => resumesOwnedSession(invocation, owned))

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

describe('parseResumeInvocations through resource and lock wrappers', () => {
  it.each([
    ['ionice -c 3 claude --resume sess-1', 'claude', 'sess-1'],
    ['ionice -c3 claude --resume sess-1', 'claude', 'sess-1'],
    ['ionice -n 5 claude --resume sess-1', 'claude', 'sess-1'],
    ['stdbuf -oL claude --resume sess-1', 'claude', 'sess-1'],
    ['stdbuf -o L claude --resume sess-1', 'claude', 'sess-1'],
    ['taskset -c 0-3 claude --resume sess-1', 'claude', 'sess-1'],
    ['taskset -c -a 0-3 claude --resume sess-1', 'claude', 'sess-1'],
    ['taskset -c -- 0-3 claude --resume sess-1', 'claude', 'sess-1'],
    ['taskset --cpu-list 0-3 claude --resume sess-1', 'claude', 'sess-1'],
    ['taskset 03 claude --resume sess-1', 'claude', 'sess-1'],
    ['chrt -f 50 claude --resume sess-1', 'claude', 'sess-1'],
    ['chrt -o claude --resume sess-1', 'claude', 'sess-1'],
    ['chrt -U 512 -f 50 claude --resume sess-1', 'claude', 'sess-1'],
    ['flock /tmp/orca.lock claude --resume sess-1', 'claude', 'sess-1'],
    ['flock -w 5 /tmp/orca.lock claude --resume sess-1', 'claude', 'sess-1'],
    ['flock --wait 5 /tmp/orca.lock claude --resume sess-1', 'claude', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })

  it('does not skip past the wrapped program', () => {
    expect(targets('ionice -c 3 echo claude --resume sess-1')).toEqual([])
    expect(targets('stdbuf -oL echo claude --resume sess-1')).toEqual([])
    expect(targets('taskset -c 0-3 echo claude --resume sess-1')).toEqual([])
    expect(targets('chrt -f 50 echo claude --resume sess-1')).toEqual([])
    expect(targets('chrt -i echo claude --resume sess-1')).toEqual([])
    expect(targets('flock /tmp/orca.lock echo claude --resume sess-1')).toEqual([])
    expect(targets('flock orca=lock echo claude --resume sess-1')).toEqual([])
  })
})

describe('parseResumeInvocations through user and session wrappers', () => {
  it.each([
    ['caffeinate -t 600 claude --resume sess-1', 'claude', 'sess-1'],
    ['caffeinate -w 1234 claude --resume sess-1', 'claude', 'sess-1'],
    ['doas -u agent claude --resume sess-1', 'claude', 'sess-1'],
    ['doas -a passwd -u agent claude --resume sess-1', 'claude', 'sess-1'],
    ['runuser -u agent -- claude --resume sess-1', 'claude', 'sess-1'],
    ['runuser -u agent -s /bin/sh -- claude --resume sess-1', 'claude', 'sess-1'],
    ['setpriv --reuid agent claude --resume sess-1', 'claude', 'sess-1'],
    ['setpriv --groups staff claude --resume sess-1', 'claude', 'sess-1'],
    [
      'setpriv --landlock-access fs --landlock-rule path:read:/x claude --resume sess-1',
      'claude',
      'sess-1'
    ],
    ['setpriv --ptracer any --seccomp-filter f claude --resume sess-1', 'claude', 'sess-1'],
    ['pkexec --user agent claude --resume sess-1', 'claude', 'sess-1'],
    ['pkexec -u agent claude --resume sess-1', 'claude', 'sess-1'],
    ['dbus-run-session -- claude --resume sess-1', 'claude', 'sess-1'],
    ['dbus-run-session --config-file /tmp/bus.conf claude --resume sess-1', 'claude', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })

  it('does not skip past the wrapped program', () => {
    expect(targets('caffeinate -t 600 echo claude --resume sess-1')).toEqual([])
    expect(targets('doas -u agent echo claude --resume sess-1')).toEqual([])
    expect(targets('runuser -u agent -- echo claude --resume sess-1')).toEqual([])
    expect(targets('setpriv --reuid agent echo claude --resume sess-1')).toEqual([])
    expect(targets('pkexec --user agent echo claude --resume sess-1')).toEqual([])
    expect(targets('dbus-run-session -- echo claude --resume sess-1')).toEqual([])
  })
})

describe('parseResumeInvocations through isolation and limit wrappers', () => {
  it.each([
    ['unshare -r claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare -Urn claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare --map-user 1000 claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare --map-user=1000 claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare --wd /tmp claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare -n -p -f --mount-proc claude --resume sess-1', 'claude', 'sess-1'],
    ['chroot /srv/agents claude --resume sess-1', 'claude', 'sess-1'],
    ['chroot --userspec=1000:1000 /srv claude --resume sess-1', 'claude', 'sess-1'],
    ['chroot -u nobody /srv claude --resume sess-1', 'claude', 'sess-1'],
    ['systemd-run --user --scope -- claude --resume sess-1', 'claude', 'sess-1'],
    ['systemd-run --unit agent --property MemoryMax=2G claude --resume sess-1', 'claude', 'sess-1'],
    ['numactl -N 0 claude --resume sess-1', 'claude', 'sess-1'],
    ['numactl --cpunodebind=0 --membind 1 claude --resume sess-1', 'claude', 'sess-1'],
    ['strace -f -o /tmp/trace claude --resume sess-1', 'claude', 'sess-1'],
    ['strace -e trace=execve claude --resume sess-1', 'claude', 'sess-1'],
    ['strace --string-limit 128 claude --resume sess-1', 'claude', 'sess-1'],
    ['numactl --cpubind 0 claude --resume sess-1', 'claude', 'sess-1'],
    ['numactl -c 0 claude --resume sess-1', 'claude', 'sess-1'],
    ['numactl -w 0,1 claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare --owner 1:1 claude --resume sess-1', 'claude', 'sess-1'],
    ['unshare -l /x claude --resume sess-1', 'claude', 'sess-1'],
    ['systemd-run --on-active 1s claude --resume sess-1', 'claude', 'sess-1'],
    ['strace --signals none claude --resume sess-1', 'claude', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })

  it('does not skip past the wrapped program', () => {
    expect(targets('unshare -r echo claude --resume sess-1')).toEqual([])
    expect(targets('unshare --map-user 1000 echo claude --resume sess-1')).toEqual([])
    expect(targets('chroot /srv echo claude --resume sess-1')).toEqual([])
    expect(targets('systemd-run --scope echo claude --resume sess-1')).toEqual([])
    expect(targets('numactl -N 0 echo claude --resume sess-1')).toEqual([])
    expect(targets('strace -o /tmp/trace echo claude --resume sess-1')).toEqual([])
  })
})

describe('parseResumeInvocations through sandbox wrappers', () => {
  it.each([
    ['bwrap --ro-bind / / --dev /dev --proc /proc claude --resume sess-1', 'claude', 'sess-1'],
    [
      'bwrap --bind /tmp /tmp --setenv FOO bar --chdir /repo claude --resume sess-1',
      'claude',
      'sess-1'
    ],
    ['bwrap --chmod 755 /tmp --symlink /x /y -- claude --resume sess-1', 'claude', 'sess-1'],
    ['bwrap --unshare-all --die-with-parent claude --resume sess-1', 'claude', 'sess-1'],
    ['bwrap --ro-bind / / --json-status-fd 3 codex resume sess-1', 'codex', 'sess-1'],
    ['bwrap --overlay-src /a --overlay /rw /work /repo claude --resume sess-1', 'claude', 'sess-1'],
    [
      'bwrap --overlay-src /a --overlay-src /b --ro-overlay /repo --umask 022 claude --resume sess-1',
      'claude',
      'sess-1'
    ],
    ['bwrap --overlay-src /a --tmp-overlay /repo codex resume sess-1', 'codex', 'sess-1']
  ] as const)('matches %s to provider %s', (command, provider, target) => {
    expect(targets(command)).toEqual([{ provider, target }])
  })

  it('does not skip past the wrapped program', () => {
    expect(targets('bwrap --ro-bind / / echo claude --resume sess-1')).toEqual([])
    expect(targets('bwrap --bind /tmp /tmp echo claude --resume sess-1')).toEqual([])
    expect(targets('bwrap --setenv FOO bar echo claude --resume sess-1')).toEqual([])
    expect(
      targets('bwrap --overlay-src /a --overlay /rw /work /repo echo claude --resume sess-1')
    ).toEqual([])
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

// Auggie's chat and CLI share `sessions-v2`, so a terminal resume reaches a chat-owned session.
describe('parseResumeInvocations for Auggie', () => {
  it.each([
    ['auggie --session sess-1', [{ provider: 'aug', target: 'sess-1' }]],
    ['auggie --session=sess-1', [{ provider: 'aug', target: 'sess-1' }]],
    ['auggie --resume', [{ provider: 'aug', target: null }]],
    ['auggie -r', [{ provider: 'aug', target: null }]],
    ['auggie --continue', [{ provider: 'aug', target: null }]],
    ['auggie -c', [{ provider: 'aug', target: null }]],
    ['auggie --fork sess-1', []],
    ['auggie --acp', []]
  ])('reads `%s`', (command, expected) => {
    expect(targets(command)).toEqual(expected)
  })

  const uuid = '0b6f3c1e-2d4a-4f8b-9c7e-1a2b3c4d5e6f'

  it.each([
    [`auggie --session ${uuid}`, true],
    ['auggie --session 0b6f3c1e', true],
    [`auggie --session /home/u/.augment/sessions-v2/2026-12-13T10-15-00_${uuid}.jsonl`, true],
    [`auggie --session 'C:\\Users\\u\\.augment\\sessions-v2\\x_${uuid}.jsonl'`, true],
    ['auggie --session 1a2b3c4d', false]
  ])('guards `%s` against an owned session: %s', (command, expected) => {
    expect(resumesOwned(command, ownedSession('aug', uuid))).toBe(expected)
  })
})

// A bare Goose `--resume` lists only terminal sessions, but an identifier can name an Acp chat.
describe('parseResumeInvocations for Goose', () => {
  it.each([
    [
      'goose session --resume --session-id 20251213_101500_abcd',
      [{ provider: 'goose', target: '20251213_101500_abcd' }]
    ],
    [
      'goose run --resume --session-id=20251213_101500_abcd',
      [{ provider: 'goose', target: '20251213_101500_abcd' }]
    ],
    ['goose session --resume --id sess-1', [{ provider: 'goose', target: 'sess-1' }]],
    ['goose session -r -n sess-1', [{ provider: 'goose', target: 'sess-1' }]],
    ['goose session --resume --name sess-1', [{ provider: 'goose', target: 'sess-1' }]],
    [
      'goose session --resume --path /a/20251213_101500_abcd.jsonl',
      [{ provider: 'goose', target: '/a/20251213_101500_abcd.jsonl' }]
    ],
    ['goose session --resume', []],
    ['goose session -r', []],
    ['goose session --name sess-1', []],
    ['goose session --resume --fork --session-id 20251213_101500_abcd', []],
    ['goose acp', []]
  ])('reads `%s`', (command, expected) => {
    expect(targets(command)).toEqual(expected)
  })

  it.each([
    ['goose session --resume --session-id 20261213_12', true],
    ['goose session --resume --path /a/20261213_12.jsonl', true],
    ['goose session --resume --session-id 20261213_1', false],
    ['goose session --resume --path /a/20261213_1.jsonl', false],
    ['goose session --resume --fork --session-id 20261213_12', false]
  ])('guards `%s` against owned session 20261213_12: %s', (command, expected) => {
    expect(resumesOwned(command, ownedSession('goose', '20261213_12'))).toBe(expected)
  })
})

describe('parseResumeInvocations for Muse', () => {
  const uuid = '0b6f3c1e-2d4a-4f8b-9c7e-1a2b3c4d5e6f'

  it.each([
    [`muse resume ${uuid}`, [{ provider: 'muse', target: uuid }]],
    ['muse resume api-review-482731', [{ provider: 'muse', target: null }]],
    ['muse resume --last', [{ provider: 'muse', target: null }]],
    ['muse resume', [{ provider: 'muse', target: null }]],
    [`muse exec --session-id ${uuid} "Continue"`, [{ provider: 'muse', target: uuid }]],
    [`muse exec --session-id=${uuid} "Continue"`, [{ provider: 'muse', target: uuid }]],
    ['muse exec --session-id', [{ provider: 'muse', target: null }]],
    ['muse exec "resume the task"', []],
    ['muse "exec --session-id 0b6f3c1e-2d4a-4f8b-9c7e-1a2b3c4d5e6f"', []],
    ['muse acp', []]
  ])('reads `%s`', (command, expected) => {
    expect(targets(command)).toEqual(expected)
  })

  it.each([
    [`muse exec --session-id ${uuid} "Continue"`, true],
    [`muse exec --session-id=${uuid} "Continue"`, true],
    ['muse resume api-review-482731', true],
    ['muse exec --session-id 11111111-2222-4333-8444-555555555555 "Continue"', false],
    ['muse exec "Continue"', false]
  ])('guards `%s` against an owned session: %s', (command, expected) => {
    expect(resumesOwned(command, ownedSession('muse', uuid))).toBe(expected)
  })
})
