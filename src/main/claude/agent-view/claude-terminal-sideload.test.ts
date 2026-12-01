import { delimiter, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { claudeTerminalAccountContext } from './claude-terminal-account-context'
import {
  prewarmClaudeTerminalSideload,
  prepareClaudeTerminalSideload
} from './claude-terminal-sideload'
import {
  CLAUDE_PLUGIN_DIR_FLAG,
  createClaudeCliFlagSupport
} from '../cli-capabilities/claude-cli-flag-support'
import {
  CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV,
  CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'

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
    signal: null
  }))
  const deps = {
    support,
    resolveCommandOnLocalPath: async () => '/bin/claude',
    runProcess: run,
    runWslProbe: run,
    folderExists: async () => true,
    wslFolderExists: async () => true,
    blockedWslDistro: async () => null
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
    expect(launch.env.CLAUDE_CONFIG_DIR).toBe('/account/locked')
    expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    expect(launch.env.ORCA_CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(launch.env[CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV]).toBe('/orca/plugin')
    expect(launch.env[CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV]).toBe('/account/locked')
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
      signal: null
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
      signal: null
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
    deps.runWslProbe.mockResolvedValueOnce({
      code: 1,
      stdout: '',
      stderr: refusal,
      timedOut: false,
      signal: null
    })
    await prewarmClaudeTerminalSideload({ ...launch, wsl: { distro: 'work' } }, deps)
    prepareClaudeTerminalSideload({ ...launch, wsl: { distro: 'work' } }, support)
    expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    expect(deps.runWslProbe.mock.calls[1][0]).toMatchObject({
      distro: 'work',
      program: 'claude',
      configDirToCheck: '/account/locked'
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
      {
        command: '/bin/claude',
        cwd: '/project',
        env: { CLAUDE_CONFIG_DIR: '/account/login-shell' }
      },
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

  it('respects newline, CRLF, comment, and redirection command boundaries in POSIX account inference', () => {
    const { support } = fixture()
    support.observeExit(
      { command: '/bin/claude', cwd: '/project', env: input('/account/locked').env },
      new Error(refusal)
    )
    // Prior command's scoped prefix must not hide the inherited refused account across a literal newline.
    for (const command of [
      'CLAUDE_CONFIG_DIR=/account/open make\nclaude',
      'CLAUDE_CONFIG_DIR=/account/open make\r\nclaude',
      'CLAUDE_CONFIG_DIR=/account/open make 2>&1\nclaude',
      'CLAUDE_CONFIG_DIR=/account/open make # CLAUDE_CONFIG_DIR=/account/open\nclaude',
      'CLAUDE_CONFIG_DIR=/account/open make \\\n  target\nclaude',
      'CLAUDE_CONFIG_DIR=/account/open make; claude'
    ]) {
      const launch = { ...input('/account/locked'), command }
      prepareClaudeTerminalSideload(launch, support)
      expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
      expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    }

    // A later command line targeting the locked account still suppresses the plugin.
    const secondLineLocked = {
      ...input('/account/open'),
      command: 'make all\nCLAUDE_CONFIG_DIR=/account/locked claude'
    }
    prepareClaudeTerminalSideload(secondLineLocked, support)
    expect(secondLineLocked.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
    expect(secondLineLocked.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  })

  it('honors env -u, env --unset, unset, export, and fish set --erase in POSIX account inference', () => {
    const { support } = fixture()
    const defaultHome = join('/home/test-user', '.claude')
    support.observeExit(
      { command: '/bin/claude', cwd: '/project', env: input('/account/locked').env },
      new Error(refusal)
    )

    // Unsetting CLAUDE_CONFIG_DIR falls back to $HOME/.claude (not the inherited refused account).
    for (const command of [
      'env -u CLAUDE_CONFIG_DIR claude',
      'env --unset=CLAUDE_CONFIG_DIR claude',
      'env --unset CLAUDE_CONFIG_DIR claude',
      'env -uCLAUDE_CONFIG_DIR claude',
      '/usr/bin/env -u CLAUDE_CONFIG_DIR claude',
      'command env -u CLAUDE_CONFIG_DIR claude',
      'CLAUDE_CONFIG_DIR=/account/locked env -u CLAUDE_CONFIG_DIR claude',
      'unset CLAUDE_CONFIG_DIR; claude',
      'unset CLAUDE_CONFIG_DIR\nclaude',
      'unset -v CLAUDE_CONFIG_DIR && claude',
      'unset -- CLAUDE_CONFIG_DIR; claude',
      'export -n CLAUDE_CONFIG_DIR; claude',
      'export CLAUDE_CONFIG_DIR=/account/open\nclaude',
      'set --erase -g CLAUDE_CONFIG_DIR; claude',
      'env -u CLAUDE_CONFIG_DIR exec claude',
      'env -i claude'
    ]) {
      const env: Record<string, string> = {
        ...input('/account/locked').env,
        HOME: '/home/test-user'
      }
      const launch = { ...input('/account/locked'), command, env }
      prepareClaudeTerminalSideload(launch, support)
      expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
    }

    // Re-assigning after env -u, unsetting a function only (`unset -f`), or unsetting inside a
    // pipeline/background subshell still resolves to the locked account; `>|` is a redirect, not a pipe.
    for (const command of [
      'env -u CLAUDE_CONFIG_DIR CLAUDE_CONFIG_DIR=/account/locked claude',
      'unset -f CLAUDE_CONFIG_DIR; claude',
      'unset CLAUDE_CONFIG_DIR | cat; claude',
      'unset CLAUDE_CONFIG_DIR & claude',
      'echo hi >| /tmp/out; claude'
    ]) {
      const env: Record<string, string> = {
        ...input('/account/locked').env,
        HOME: '/home/test-user'
      }
      const launch = { ...input('/account/locked'), command, env }
      prepareClaudeTerminalSideload(launch, support)
      expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    }

    // `export -n NAME=value` unexports NAME from children instead of exporting `value`.
    for (const command of [
      'export -n CLAUDE_CONFIG_DIR=/account/open; claude',
      'export -n CLAUDE_CONFIG_DIR=/account/locked; claude'
    ]) {
      const env: Record<string, string> = {
        ...input('/account/locked').env,
        HOME: '/home/test-user'
      }
      const launch = { ...input('/account/locked'), command, env }
      prepareClaudeTerminalSideload(launch, support)
      expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
    }

    // Conditional mutations, earlier async-list stages (zsh vs bash), final pipeline stages (zsh),
    // double-quoted backticks, and dynamically expanded builtin arguments resolve to unknown.
    for (const command of [
      'false && unset CLAUDE_CONFIG_DIR; claude',
      'false && export CLAUDE_CONFIG_DIR=/account/locked; claude',
      'true || unset CLAUDE_CONFIG_DIR; claude',
      'export CLAUDE_CONFIG_DIR=/account/locked && true & claude',
      'printf x | export CLAUDE_CONFIG_DIR=/account/locked; claude',
      'export "`printf CLAUDE_CONFIG_DIR=/account/locked`"; claude',
      'export "$DYNAMIC_VAR"; claude'
    ]) {
      expect(
        claudeTerminalAccountContext(
          {
            ...input('/account/open'),
            command,
            env: { ...input('/account/open').env, HOME: '/home/test-user' }
          },
          false
        )
      ).toBeNull()
    }

    // Orca's dual fish/sh clearEnvCommand unconditionally clears CLAUDE_CONFIG_DIR.
    const clearEnv: Record<string, string> = {
      ...input('/account/locked').env,
      HOME: '/home/test-user'
    }
    const clearCmdLaunch = {
      ...input('/account/locked'),
      command:
        'command test -n "$fish_pid" && set --erase -g CLAUDE_CONFIG_DIR; command test -z "$fish_pid" && unset CLAUDE_CONFIG_DIR; true; claude',
      env: clearEnv
    }
    prepareClaudeTerminalSideload(clearCmdLaunch, support)
    expect(clearCmdLaunch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')

    // When the default home itself is refused, env -u CLAUDE_CONFIG_DIR claude strips the plugin.
    support.observeExit(
      {
        command: '/bin/claude',
        cwd: '/project',
        env: { CLAUDE_CONFIG_DIR: defaultHome }
      },
      new Error(refusal)
    )
    const unsetEnv: Record<string, string> = {
      ...input('/account/open').env,
      HOME: '/home/test-user'
    }
    const unsetToRefusedDefault = {
      ...input('/account/open'),
      command: 'env -u CLAUDE_CONFIG_DIR claude',
      env: unsetEnv
    }
    prepareClaudeTerminalSideload(unsetToRefusedDefault, support)
    expect(unsetToRefusedDefault.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  })

  it('skips queued WSL probes after guest profile removal without launching wsl.exe', async () => {
    const { deps, run } = fixture()
    let guestFolderPresent = true
    const wslFolderExists = vi.fn(async () => guestFolderPresent)
    const gate = Promise.withResolvers<void>()
    const bothActive = Promise.withResolvers<void>()
    let activeCalls = 0
    const runWslProbe = vi.fn(async () => {
      activeCalls++
      if (activeCalls === 2) {
        bothActive.resolve()
      }
      if (activeCalls <= 2) {
        await gate.promise
      }
      return { code: 1, stdout: '', stderr: 'unrelated failure', timedOut: false }
    })
    const wslDeps = { ...deps, runWslProbe, wslFolderExists }

    const active = ['/home/qa/profiles/a', '/home/qa/profiles/b'].map((dir) =>
      prewarmClaudeTerminalSideload({ ...input(dir), wsl: { distro: 'work' } }, wslDeps)
    )
    await bothActive.promise
    const queued = Array.from({ length: 10 }, (_, index) =>
      prewarmClaudeTerminalSideload(
        { ...input(`/home/qa/profiles/removed-${index}`), wsl: { distro: 'work' } },
        wslDeps
      )
    )
    // Simulate guest profile removal while those 10 WSL probes wait behind the 2 active slots.
    guestFolderPresent = false
    gate.resolve()
    await Promise.all([...active, ...queued])
    expect(runWslProbe).toHaveBeenCalledTimes(2)
    expect(run).not.toHaveBeenCalled()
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

  it('skips probing and suppressing under Windows-only CLAUDE_CONFIG_DIR/w', async () => {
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
      signal: null
    })
    const locked = { ...input('.claude'), cwd: '/project/locked' }
    await prewarmClaudeTerminalSideload(locked, deps)
    prepareClaudeTerminalSideload(locked, support)
    prepareClaudeTerminalSideload(open, support)
    expect(locked.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    expect(open.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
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

  it('recognizes compact redirects and quoted executable paths accurately', () => {
    const { support } = fixture()
    support.observeExit(
      { command: '/bin/claude', cwd: '/project', env: input().env },
      new Error(refusal)
    )
    const redirect = {
      ...input('/account/open'),
      command: 'CLAUDE_CONFIG_DIR=/account/locked claude>log'
    }
    prepareClaudeTerminalSideload(redirect, support)
    expect(redirect.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
    const quoted = {
      ...input('/account/open'),
      command: "CLAUDE_CONFIG_DIR=/account/locked '/tools/claude>other/bin'"
    }
    prepareClaudeTerminalSideload(quoted, support)
    expect(quoted.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
    const quotedClaude = {
      ...input('/account/open'),
      command: "CLAUDE_CONFIG_DIR=/account/locked '/tools/a>b/claude'"
    }
    prepareClaudeTerminalSideload(quotedClaude, support)
    expect(quotedClaude.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('')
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

  it('uses the authenticated daemon account rather than the app or older-daemon fallback', () => {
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

    const legacyDaemon = { ...input(), inheritedAccountEnv: null }
    delete legacyDaemon.env.CLAUDE_CONFIG_DIR
    prepareClaudeTerminalSideload(legacyDaemon, support)
    expect(legacyDaemon.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')
    legacyDaemon.command = 'CLAUDE_CONFIG_DIR=/account/locked claude'
    prepareClaudeTerminalSideload(legacyDaemon, support)
    expect(legacyDaemon.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
  })

  it('probes and strips ORCA_CLAUDE_HOOK_PLUGIN_DIR even when agent-view plugin env is absent', async () => {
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
    expect(launch.env[CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV]).toBe('/orca/hooks-plugin')
    expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/user/plugin')
  })

  it('skips running Claude if the config folder is removed during async resolution or invalidation', async () => {
    const { deps, run } = fixture()
    let exists = true
    const resolveCommandOnLocalPath = vi.fn(async () => {
      exists = false
      return '/bin/claude'
    })
    await prewarmClaudeTerminalSideload(input(), {
      ...deps,
      resolveCommandOnLocalPath,
      folderExists: async () => exists
    })
    expect(run).not.toHaveBeenCalled()

    let current = true
    let checks = 0
    await prewarmClaudeTerminalSideload(
      { ...input(), isCurrent: () => current },
      {
        ...deps,
        folderExists: async () => {
          checks++
          if (checks === 2) {
            current = false
          }
          return true
        }
      }
    )
    expect(checks).toBe(2)
    expect(run).not.toHaveBeenCalled()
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

  it('forwards the host shutdown AbortSignal to both local and WSL sideload probes and handles Windows/cd overrides', async () => {
    const { deps } = fixture()
    const seenLocalSignals: (AbortSignal | undefined)[] = []
    const seenWslSignals: (AbortSignal | undefined)[] = []
    const runProcess = vi.fn(async (spec: { signal?: AbortSignal }) => {
      seenLocalSignals.push(spec.signal)
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: noInput,
        timedOut: false
      }
    })
    const runWslProbe = vi.fn(async (options: { signal?: AbortSignal }) => {
      seenWslSignals.push(options.signal)
      return {
        code: 1,
        stdout: '',
        stderr: noInput,
        timedOut: false
      }
    })
    await prewarmClaudeTerminalSideload(input('/account/local-signal'), { ...deps, runProcess })
    expect(seenLocalSignals[0]).toBeInstanceOf(AbortSignal)
    await prewarmClaudeTerminalSideload(
      { ...input('/home/qa/wsl-signal'), wsl: { distro: 'work' } },
      { ...deps, runWslProbe }
    )
    expect(seenWslSignals[0]).toBeInstanceOf(AbortSignal)

    // Subfolder `cd` updates resolved cwd so relative executables and relative config dirs match the target directory.
    const cdCtx = claudeTerminalAccountContext({
      ...input('./.claude'),
      cwd: '/project',
      command: 'cd /other && ./claude'
    })
    expect(cdCtx?.cwd).toBe('/other')
    expect(cdCtx?.command).toBe('./claude')

    // Windows cmd and PowerShell explicit account overrides replace an inherited refused account,
    // snapshot state at Claude invocation (ignoring post-exit cleanup), and reject ambiguous flags/cd.
    const { support } = fixture()
    support.observeExit(
      { command: 'C:\\bin\\claude.exe', cwd: 'C:\\proj', env: { CLAUDE_CONFIG_DIR: 'C:\\locked' } },
      new Error(refusal)
    )
    const cmdLaunch = {
      ...input('C:\\locked'),
      cwd: 'C:\\proj',
      shell: 'cmd' as const,
      command: 'set "CLAUDE_CONFIG_DIR=C:\\open" && C:\\bin\\claude.exe & set "CLAUDE_CONFIG_DIR="'
    }
    prepareClaudeTerminalSideload(cmdLaunch, support)
    expect(cmdLaunch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')

    const psLaunch = {
      ...input('C:\\locked'),
      cwd: 'C:\\proj',
      shell: 'powershell' as const,
      command:
        "$env:CLAUDE_CONFIG_DIR='C:\\open'; & 'C:\\bin\\claude.exe'; Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue"
    }
    prepareClaudeTerminalSideload(psLaunch, support)
    expect(psLaunch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/plugin')

    expect(
      claudeTerminalAccountContext(
        {
          ...input('C:\\open'),
          cwd: 'C:\\proj',
          shell: 'cmd' as const,
          command: 'cd D:\\sub & .\\claude.exe'
        },
        false
      )
    ).toBeNull()
    expect(
      claudeTerminalAccountContext(
        {
          ...input('C:\\open'),
          cwd: 'C:\\proj',
          shell: 'powershell' as const,
          command: 'Remove-Item Env:CLAUDE_CONFIG_DIR -WhatIf; claude'
        },
        false
      )
    ).toBeNull()
  })
})
