import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { prepareClaudeTerminalSideload } from './claude-terminal-sideload'
import { createClaudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'
import {
  CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV,
  CLAUDE_DEFERRED_CONFIG_DIR_ENV,
  CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { getPosixClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { runSupervisedPosixProbe, runWslSideloadProbe } from './claude-wsl-probe-runner'

const refusal =
  "Error: --plugin-dir, CLAUDE_CODE_PLUGIN_DIRS are disabled by your organization's managed settings (disableSideloadFlags)."

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('WSL probe process-group lifecycle and terminal account-switch plugin restoration', () => {
  it('terminates stalled guest process groups and grandchildren before releasing active slot credit', async () => {
    if (process.platform === 'win32') {
      return
    }
    const sandbox = mkdtempSync(join(tmpdir(), 'orca-wsl-probe-group-'))
    const pidFile = join(sandbox, 'pids.txt')
    const stallScript = join(sandbox, 'stall.sh')
    // Leader ignores SIGTERM and spawns a grandchild that also ignores SIGTERM and sleeps 60s.
    writeFileSync(
      stallScript,
      [
        '#!/bin/sh',
        'trap "" TERM',
        '( trap "" TERM; sleep 60 ) </dev/null >/dev/null 2>&1 &',
        'gc=$!',
        `printf "%s %s\\n" "$$" "$gc" > "${pidFile}"`,
        'wait'
      ].join('\n'),
      'utf8'
    )
    chmodSync(stallScript, 0o755)
    try {
      const support = createClaudeCliFlagSupport({
        probe: async () => '2.1.325',
        keyOf: async (command, cwd) => `${command}:${cwd}`,
        budgetMs: 1000,
        now: () => performance.now()
      })
      let aliveAtSlotRelease = false
      let observedPids: number[] = []
      const result = await support.probeSideload!(
        {
          command: stallScript,
          cwd: sandbox,
          hostKey: 'wsl:work',
          accountConfigDir: sandbox,
          env: {}
        },
        async (start) => {
          expect(start()).toBe(true)
          const outcome = await runSupervisedPosixProbe({
            cwd: sandbox,
            program: stallScript,
            args: [],
            timeoutMs: 250,
            graceMs: 150,
            configDirToCheck: sandbox
          })
          // Both leader and grandchild must already be dead before probeSideload releases active credit.
          observedPids = readFileSync(pidFile, 'utf8')
            .trim()
            .split(/\s+/)
            .map((value) => Number.parseInt(value, 10))
          aliveAtSlotRelease = observedPids.some((pid) => isPidAlive(pid))
          return outcome
        }
      )
      expect(result).toBe('unknown')
      expect(observedPids.length).toBe(2)
      expect(aliveAtSlotRelease).toBe(false)

      // Also verify guest-side TOCTOU configDir check skips launch when folder is absent.
      const missingDir = join(sandbox, 'deleted-profile')
      const skipped = await runSupervisedPosixProbe({
        cwd: sandbox,
        program: stallScript,
        args: [],
        timeoutMs: 250,
        graceMs: 150,
        configDirToCheck: missingDir
      })
      expect(skipped.skipped).toBe(true)
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })

  it('forwards supervisor script and barrier margin through runWslSideloadProbe', async () => {
    const runner = vi.fn(async (_spec: unknown) => ({
      environmentResolved: true,
      code: 1,
      stdout: '',
      stderr: refusal,
      timedOut: false
    }))
    const res = await runWslSideloadProbe(
      {
        distro: 'work',
        cwd: '/project',
        program: 'claude',
        args: ['--plugin-dir', '/orca/plugin', '--print'],
        env: { CLAUDE_CONFIG_DIR: '/home/qa/.claude' },
        timeoutMs: 15_000,
        maxOutputBytes: 8192,
        configDirToCheck: '/home/qa/.claude'
      },
      runner
    )
    expect(res.timedOut).toBe(false)
    expect(res.stderr).toBe(refusal)
    expect(runner.mock.calls[0][0]).toMatchObject({
      distro: 'work',
      shell: 'sh',
      terminationBarrier: true,
      timeoutMs: 23_000
    })
  })

  it('restores eligible plugins when an existing terminal switches from a refused account to an allowed account', () => {
    if (process.platform === 'win32') {
      return
    }
    const sandbox = mkdtempSync(join(tmpdir(), 'orca-claude-account-switch-'))
    const fakeBin = join(sandbox, 'bin')
    const homeDir = join(sandbox, 'home')
    const lockedDir = join(sandbox, 'account-locked')
    const openDir = join(sandbox, 'account-open')
    const customDir = join(sandbox, 'account-custom')
    const userPlugin = join(sandbox, 'user-plugin')
    const viewPlugin = join(sandbox, 'orca-view-plugin')
    const hookPlugin = join(sandbox, 'orca-hook-plugin')
    const pointerFile = join(sandbox, 'selected-host')
    mkdirSync(fakeBin, { recursive: true })
    mkdirSync(join(homeDir, '.claude'), { recursive: true })
    mkdirSync(lockedDir, { recursive: true })
    mkdirSync(openDir, { recursive: true })
    mkdirSync(customDir, { recursive: true })
    mkdirSync(join(viewPlugin, '.claude-plugin'), { recursive: true })
    mkdirSync(join(hookPlugin, 'hooks'), { recursive: true })
    writeFileSync(join(viewPlugin, '.claude-plugin', 'plugin.json'), '{}')
    writeFileSync(join(hookPlugin, 'hooks', 'hooks.json'), '{}')
    writeFileSync(pointerFile, lockedDir)

    const fakeClaude = join(fakeBin, 'claude')
    writeFileSync(
      fakeClaude,
      '#!/bin/sh\nprintf "CFG=%s|PLUGINS=%s|ORCA_CFG=%s\\n" "${CLAUDE_CONFIG_DIR:-}" "${CLAUDE_CODE_PLUGIN_DIRS:-}" "${ORCA_CLAUDE_CONFIG_DIR:-}"\n'
    )
    chmodSync(fakeClaude, 0o755)

    try {
      const support = createClaudeCliFlagSupport({
        probe: async () => '2.1.325',
        keyOf: async (command, cwd) => `${command}:${cwd}`,
        budgetMs: 1000,
        now: () => performance.now()
      })
      support.observeExit(
        { command: fakeClaude, cwd: sandbox, env: { CLAUDE_CONFIG_DIR: lockedDir } },
        new Error(refusal)
      )
      const launch = {
        command: undefined,
        cwd: sandbox,
        shell: 'posix' as const,
        env: {
          CLAUDE_CONFIG_DIR: lockedDir,
          ORCA_CLAUDE_INJECTED_CONFIG_DIR: lockedDir,
          ORCA_CLAUDE_PROFILE_POINTER: pointerFile,
          CLAUDE_CODE_PLUGIN_DIRS: [userPlugin, viewPlugin].join(':'),
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewPlugin,
          ORCA_CLAUDE_CONFIG_DIR: lockedDir,
          ORCA_CLAUDE_HOOK_PLUGIN_DIR: hookPlugin
        }
      }
      prepareClaudeTerminalSideload(launch, support)
      expect(launch.env.CLAUDE_CODE_PLUGIN_DIRS).toBe(userPlugin)
      expect(launch.env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
      expect(launch.env.ORCA_CLAUDE_HOOK_PLUGIN_DIR).toBeUndefined()
      expect(launch.env[CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV]).toBe(viewPlugin)
      expect(launch.env[CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV]).toBe(hookPlugin)
      expect(launch.env[CLAUDE_DEFERRED_CONFIG_DIR_ENV]).toBe(lockedDir)

      const fn = getPosixClaudeShellFunction()
      const script = [
        fn,
        'echo "1:$(claude)"',
        `printf '%s' '${openDir}' > '${pointerFile}'`,
        'echo "2:$(claude)"',
        `echo "3:$(CLAUDE_CONFIG_DIR='${customDir}' claude)"`,
        `printf '%s' '' > '${pointerFile}'`,
        'echo "4:$(claude)"',
        `printf '%s' '${lockedDir}' > '${pointerFile}'`,
        'echo "5:$(claude)"',
        'echo "OUTER:${CLAUDE_CODE_PLUGIN_DIRS:-}|${ORCA_CLAUDE_CONFIG_DIR:-}"'
      ].join('\n')

      const shells = ['/bin/bash', '/bin/zsh'].filter((shellBin) => existsSync(shellBin))
      expect(shells.length).toBeGreaterThan(0)
      for (const shellBin of shells) {
        writeFileSync(pointerFile, lockedDir)
        const out = execFileSync(shellBin, ['-c', script], {
          env: {
            PATH: `${fakeBin}:/usr/bin:/bin`,
            HOME: homeDir,
            ...launch.env
          },
          encoding: 'utf8'
        })
          .trim()
          .split('\n')

        // 1. Refused account: Orca plugins stay stripped, user plugin preserved.
        expect(out[0]).toBe(`1:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=`)
        // 2. Switched pointer to allowed managed account: agent-view plugin restored, user plugin preserved.
        expect(out[1]).toBe(
          `2:CFG=${openDir}|PLUGINS=${userPlugin}:${viewPlugin}|ORCA_CFG=${openDir}`
        )
        // 3. Inline CLAUDE_CONFIG_DIR to unhooked custom account: both agent-view and hook plugins restored.
        expect(out[2]).toBe(
          `3:CFG=${customDir}|PLUGINS=${userPlugin}:${viewPlugin}:${hookPlugin}|ORCA_CFG=${customDir}`
        )
        // 4. Switched pointer to System default (allowed ~/.claude): agent-view plugin restored.
        expect(out[3]).toBe(`4:CFG=|PLUGINS=${userPlugin}:${viewPlugin}|ORCA_CFG=${lockedDir}`)
        // 5. Switched back to refused account: Orca plugins stripped again, user plugin preserved.
        expect(out[4]).toBe(`5:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=`)
        // Outer shell environment was never mutated.
        expect(out[5]).toBe(`OUTER:${userPlugin}|`)
      }
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })
})
