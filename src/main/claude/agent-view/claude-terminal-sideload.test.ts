import { delimiter } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  prewarmClaudeTerminalSideload,
  prepareClaudeTerminalSideload
} from './claude-terminal-sideload'
import {
  CLAUDE_PLUGIN_DIR_FLAG,
  createClaudeCliFlagSupport
} from '../cli-capabilities/claude-cli-flag-support'

const refusal =
  "Error: --plugin-dir, CLAUDE_CODE_PLUGIN_DIRS are disabled by your organization's managed settings (disableSideloadFlags)."
const noInput =
  'Error: Input must be provided either through stdin or as a prompt argument when using --print'

function fixture(stderr = refusal, now = () => performance.now()) {
  const support = createClaudeCliFlagSupport({
    probe: async () => '2.1.325',
    keyOf: async (command, cwd) => `${command}:${cwd}`,
    budgetMs: 1000,
    now,
    managedRefusalTtlMs: 60_000
  })
  const run = vi.fn(async (_options: unknown) => ({
    code: 1,
    stdout: '',
    stderr,
    timedOut: false,
    signal: null,
    environmentResolved: true
  }))
  const deps = {
    support,
    resolveCommandOnLocalPath: async () => '/bin/claude',
    runProcess: run,
    runWslProcess: run
  }
  return { support, deps, run }
}

function input(account = '/account/locked'): {
  command: string
  cwd: string
  shell: 'posix'
  env: Record<string, string>
} {
  return {
    command: 'claude --resume session',
    cwd: '/project',
    shell: 'posix',
    env: {
      CLAUDE_CONFIG_DIR: account,
      CLAUDE_CODE_PLUGIN_DIRS: '/orca/plugin',
      ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
      ORCA_CLAUDE_CONFIG_DIR: account
    }
  }
}

describe('terminal Claude under managed sideload policy', () => {
  it('remembers background refusal for the next terminal and native chat across folders', async () => {
    const { deps, support, run } = fixture()
    const launch = input()
    await prewarmClaudeTerminalSideload(launch, deps)
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env).toEqual({
      CLAUDE_CONFIG_DIR: '/account/locked',
      CLAUDE_CODE_PLUGIN_DIRS: ''
    })
    expect(
      await support.check(CLAUDE_PLUGIN_DIR_FLAG, {
        command: '/bin/claude',
        cwd: '/another-project',
        env: { CLAUDE_CONFIG_DIR: '/account/locked' }
      })
    ).toBe('unsupported')
    expect(run.mock.calls[0][0]).toMatchObject({
      input: '',
      args: [
        '--plugin-dir',
        '/orca/plugin',
        '--print',
        '--strict-mcp-config',
        '--settings',
        '{"disableAllHooks":true}'
      ]
    })

    const other = input('/account/open')
    deps.runProcess.mockResolvedValueOnce({
      code: 1,
      stdout: '',
      stderr: noInput,
      timedOut: false,
      signal: null,
      environmentResolved: true
    })
    await prewarmClaudeTerminalSideload(other, deps)
    prepareClaudeTerminalSideload(other, support)
    expect(other.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
  })

  it('keeps the plugin out after a refusal expires until a fresh probe shows the policy lifted', async () => {
    let now = 0
    const { deps, support, run } = fixture(refusal, () => now)
    await prewarmClaudeTerminalSideload(input(), deps)
    now = 120_000
    const expired = input()
    prepareClaudeTerminalSideload(expired, support)
    expect(expired.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()

    run.mockResolvedValueOnce({
      code: 1,
      stdout: '',
      stderr: noInput,
      timedOut: false,
      signal: null,
      environmentResolved: true
    })
    await prewarmClaudeTerminalSideload(input(), deps)
    const lifted = input()
    prepareClaudeTerminalSideload(lifted, support)
    expect(lifted.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
  })

  it('honors a native-chat refusal without executing another policy probe and preserves user folders', async () => {
    const { deps, support, run } = fixture()
    support.observeExit(
      { command: '/bin/claude', cwd: '/project', env: input().env },
      new Error(refusal)
    )
    const launch = input()
    launch.env.CLAUDE_CODE_PLUGIN_DIRS = ['/user/plugin', '/orca/plugin'].join(delimiter)
    await prewarmClaudeTerminalSideload(launch, deps)
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/user/plugin')
    expect(run).not.toHaveBeenCalled()
  })

  it('leaves unrelated failures unknown and isolates guest refusal memory from native launches', async () => {
    const { deps, support } = fixture('unrelated startup failure')
    const launch = input()
    await prewarmClaudeTerminalSideload(launch, deps)
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
    deps.runWslProcess.mockResolvedValueOnce({
      code: 1,
      stdout: '',
      stderr: refusal,
      timedOut: false,
      signal: null,
      environmentResolved: true
    })
    await prewarmClaudeTerminalSideload({ ...launch, wsl: { distro: 'work' } }, deps)
    prepareClaudeTerminalSideload({ ...launch, wsl: { distro: 'work' } }, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    expect(deps.runWslProcess.mock.calls[1][0]).toMatchObject({
      distro: 'work',
      program: 'claude',
      input: ''
    })
  })
})

it('never probes a setup-sequenced launch before setup finishes, but still omits a remembered refusal', async () => {
  const { deps, support, run } = fixture()
  const launch = {
    command: `bash -lc 'eval "$ORCA_SEQUENCED_STARTUP_SCRIPT"'`,
    cwd: '/project',
    shell: 'posix' as const,
    env: {
      PATH: '/project/bin:/bin',
      ORCA_SEQUENCED_STARTUP_COMMAND: 'claude --resume session',
      ORCA_CLAUDE_CONFIG_DIR: '/account/login-shell',
      ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
      CLAUDE_CODE_PLUGIN_DIRS: '/orca/plugin'
    }
  }
  await prewarmClaudeTerminalSideload(launch, deps)
  expect(run).not.toHaveBeenCalled()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: '/account/login-shell' } },
    new Error(refusal)
  )
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
})

it('suppresses remembered plugin injection for wrapped and compound commands', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  for (const command of ['env claude --resume session', 'echo ready; claude']) {
    const launch = { ...input(), command }
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  }
})

it('caches a missing CLI briefly and recovers after the retry window once installed', async () => {
  let time = 0
  const { deps, support } = fixture(refusal, () => time)
  let command: string | null = null
  const resolveCommandOnLocalPath = vi.fn(async () => command)
  const probe = { ...deps, resolveCommandOnLocalPath }
  await prewarmClaudeTerminalSideload(input(), probe)
  await prewarmClaudeTerminalSideload(input(), probe)
  expect(resolveCommandOnLocalPath).toHaveBeenCalledTimes(1)
  command = '/bin/claude'
  time += 30_000
  const launch = input()
  await prewarmClaudeTerminalSideload(launch, probe)
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
})

it('keys inherited WSL config passthrough after path translation', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', String.raw`C:\accounts\locked`)
  vi.stubEnv('WSLENV', 'CLAUDE_CONFIG_DIR/p')
  try {
    const { deps, support, run } = fixture()
    const launch = {
      command: 'claude',
      cwd: '/project',
      shell: 'posix' as const,
      wsl: { distro: 'work' },
      env: {
        ORCA_CLAUDE_CONFIG_DIR: '/home/guest/.claude',
        ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin'
      }
    }
    await prewarmClaudeTerminalSideload(launch, deps)
    expect(run.mock.calls[0][0]).toMatchObject({
      env: { CLAUDE_CONFIG_DIR: String.raw`C:\accounts\locked`, WSLENV: 'CLAUDE_CONFIG_DIR/p' }
    })
    const translated = {
      ...launch,
      env: {
        ...launch.env,
        CLAUDE_CONFIG_DIR: '/mnt/c/accounts/locked',
        WSLENV: 'CLAUDE_CONFIG_DIR'
      }
    }
    prepareClaudeTerminalSideload(translated, support)
    expect(translated.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('uses literal account prefixes even when the command cannot accept flag insertion', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  for (const command of [
    'CLAUDE_CONFIG_DIR=/account/locked claude; echo done',
    'env CLAUDE_CONFIG_DIR=/account/locked claude'
  ]) {
    const launch = { ...input('/account/open'), command }
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
  }
})

it('skips probing and suppressing under Windows-only CLAUDE_CONFIG_DIR/w so selected WSL profiles are not attributed to the default folder', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', String.raw`C:\accounts\personal`)
  vi.stubEnv('WSLENV', 'CLAUDE_CONFIG_DIR/w')
  try {
    const { deps, support, run } = fixture()
    support.observeExit(
      {
        command: 'claude',
        cwd: '/project',
        hostKey: 'wsl:work',
        accountConfigDir: '/home/guest/.claude',
        env: {}
      },
      new Error(refusal)
    )
    const launch = {
      command: 'claude',
      cwd: '/project',
      shell: 'posix' as const,
      wsl: { distro: 'work' },
      env: {
        CLAUDE_CONFIG_DIR: '/home/guest/profiles/personal/config',
        ORCA_CLAUDE_CONFIG_DIR: '/home/guest/.claude',
        ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin'
      }
    }
    await prewarmClaudeTerminalSideload(launch, deps)
    expect(run).not.toHaveBeenCalled()
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
  } finally {
    vi.unstubAllEnvs()
  }
})

it.each(['w', 'p'])(
  'forwards a literal guest account without inherited /%s transport rules',
  async (direction) => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', String.raw`C:\accounts\personal`)
    vi.stubEnv('WSLENV', `CLAUDE_CONFIG_DIR/${direction}:OTHER/p`)
    try {
      const { deps, support, run } = fixture()
      const launch = {
        command: 'CLAUDE_CONFIG_DIR=/account/locked claude',
        cwd: '/project',
        shell: 'posix' as const,
        wsl: { distro: 'work' },
        env: {
          ORCA_CLAUDE_CONFIG_DIR: '/home/guest/.claude',
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin'
        }
      }
      await prewarmClaudeTerminalSideload(launch, deps)
      expect(run.mock.calls[0][0]).toMatchObject({
        env: { CLAUDE_CONFIG_DIR: '/account/locked', WSLENV: 'OTHER/p' }
      })
      prepareClaudeTerminalSideload(launch, support)
      expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  }
)

it('keeps relative config folders isolated by their execution directory', async () => {
  const { deps, support } = fixture(noInput)
  const open = { ...input('.claude'), cwd: '/project/open' }
  await prewarmClaudeTerminalSideload(open, deps)
  deps.runProcess.mockResolvedValueOnce({
    code: 1,
    stdout: '',
    stderr: refusal,
    timedOut: false,
    signal: null,
    environmentResolved: true
  })
  const locked = { ...input('.claude'), cwd: '/project/locked' }
  await prewarmClaudeTerminalSideload(locked, deps)
  prepareClaudeTerminalSideload(locked, support)
  prepareClaudeTerminalSideload(open, support)
  expect(locked.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  expect(open.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
})

it('does not attribute an earlier command account to Claude', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = { ...input(), command: 'CLAUDE_CONFIG_DIR=/account/open make; claude' }
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
})

it('retries preparation after an execution error without caching an inconclusive fact', async () => {
  const { deps, support, run } = fixture()
  run.mockRejectedValueOnce(new Error('binary temporarily unavailable'))
  await prewarmClaudeTerminalSideload(input(), deps)
  const launch = input()
  await prewarmClaudeTerminalSideload(launch, deps)
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
})

it('recognizes an unquoted compact redirect without treating a quoted executable as a shell operator', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = {
    ...input('/account/open'),
    command: 'CLAUDE_CONFIG_DIR=/account/locked claude>log'
  }
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
  const quoted = {
    ...input('/account/open'),
    command: "CLAUDE_CONFIG_DIR=/account/locked '/tools/claude>other/bin'"
  }
  prepareClaudeTerminalSideload(quoted, support)
  expect(quoted.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
})

it.each(['~/.locked', '$HOME/.locked'])(
  'does not execute or borrow another account fact for unresolved shell path %s',
  async (account) => {
    const { deps, support, run } = fixture()
    support.observeExit(
      { command: '/bin/claude', cwd: '/project', env: input().env },
      new Error(refusal)
    )
    const launch = { ...input(), command: `CLAUDE_CONFIG_DIR=${account} claude` }
    await prewarmClaudeTerminalSideload(launch, deps)
    prepareClaudeTerminalSideload(launch, support)
    expect(run).not.toHaveBeenCalled()
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
  }
)

it('keeps a quoted operator inside a Claude executable path while resolving its account', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = {
    ...input('/account/open'),
    command: "CLAUDE_CONFIG_DIR=/account/locked '/tools/a>b/claude'"
  }
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
})

it('uses the known account when only a non-identity assignment needs shell expansion', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = { ...input(), command: 'PATH=$HOME/.local/bin:$PATH claude' }
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
})

it('uses the authenticated daemon account rather than the app or installation marker', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = {
    ...input('/account/open'),
    inheritedAccountEnv: { CLAUDE_CONFIG_DIR: '/account/open' }
  }
  delete launch.env.CLAUDE_CONFIG_DIR
  launch.env.ORCA_CLAUDE_CONFIG_DIR = '/account/locked'
  vi.stubEnv('CLAUDE_CONFIG_DIR', '/account/locked')
  try {
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
    launch.inheritedAccountEnv.CLAUDE_CONFIG_DIR = '/account/locked'
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('uses the login-shell folder when the daemon inherited the same value as the app', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = { ...input(), inheritedAccountEnv: {} }
  delete launch.env.CLAUDE_CONFIG_DIR
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  try {
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('does not use another process account when an older daemon has no snapshot', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = { ...input(), inheritedAccountEnv: null }
  delete launch.env.CLAUDE_CONFIG_DIR
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
  launch.command = 'CLAUDE_CONFIG_DIR=/account/locked claude'
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
})

it('also drops Orca status-hook plugin env when sideloading is refused while keeping user plugins', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: input().env },
    new Error(refusal)
  )
  const launch = input()
  launch.env.ORCA_CLAUDE_HOOK_PLUGIN_DIR = '/orca/hooks-plugin'
  launch.env.CLAUDE_CODE_PLUGIN_DIRS = ['/user/plugin', '/orca/plugin', '/orca/hooks-plugin'].join(
    delimiter
  )
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_HOOK_PLUGIN_DIR).toBeUndefined()
  expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/user/plugin')
})

it('skips running Claude if the config folder is removed during async PATH resolution', async () => {
  const { deps, run } = fixture()
  let exists = true
  const resolveCommandOnLocalPath = vi.fn(async () => {
    exists = false
    return '/bin/claude'
  })
  const folderExists = vi.fn(async () => exists)
  await prewarmClaudeTerminalSideload(input(), {
    ...deps,
    resolveCommandOnLocalPath,
    folderExists
  })
  expect(run).not.toHaveBeenCalled()
})

it('skips running Claude if invalidated while the final async folder check is pending', async () => {
  const { deps, run } = fixture()
  let current = true
  let checks = 0
  const folderExists = vi.fn(async () => {
    checks++
    if (checks === 2) {
      current = false
    }
    return true
  })
  await prewarmClaudeTerminalSideload(
    { ...input(), isCurrent: () => current },
    { ...deps, folderExists }
  )
  expect(checks).toBe(2)
  expect(run).not.toHaveBeenCalled()
})

it('probes and strips ORCA_CLAUDE_HOOK_PLUGIN_DIR even when subagent navigation plugin env is absent', async () => {
  const { deps, support } = fixture()
  const launch = {
    command: 'claude',
    cwd: '/project',
    shell: 'posix' as const,
    env: {
      CLAUDE_CONFIG_DIR: '/account/locked',
      ORCA_CLAUDE_HOOK_PLUGIN_DIR: '/orca/hooks-plugin',
      CLAUDE_CODE_PLUGIN_DIRS: ['/user/plugin', '/orca/hooks-plugin'].join(delimiter)
    }
  }
  await prewarmClaudeTerminalSideload(launch, deps)
  prepareClaudeTerminalSideload(launch, support)
  expect(launch.env.ORCA_CLAUDE_HOOK_PLUGIN_DIR).toBeUndefined()
  expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/user/plugin')
})

it('does not borrow an inherited refusal for wrapped POSIX commands that override CLAUDE_CONFIG_DIR', () => {
  const { support } = fixture()
  support.observeExit(
    { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: '/accounts/work' } },
    new Error(refusal)
  )
  for (const command of [
    'CLAUDE_CONFIG_DIR=/accounts/personal exec claude',
    'env CLAUDE_CONFIG_DIR=/accounts/personal sh -c "exec claude"'
  ]) {
    const launch = { ...input('/accounts/work'), command }
    prepareClaudeTerminalSideload(launch, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
  }
})
