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
import { runProcess } from '@orca/process-host'
import { createWslProcessGroupTermination } from '../../git/command-runner/process-capture/wsl-process-group-termination'
import type { WslResult, WslSpec } from '../../wsl/execution/wsl-runner'
import { prepareClaudeTerminalSideload } from './claude-terminal-sideload'
import { createClaudeCliFlagSupport } from '../cli-capabilities/claude-cli-flag-support'
import {
  CLAUDE_DEFERRED_AGENT_VIEW_PLUGIN_DIR_ENV,
  CLAUDE_DEFERRED_HOOK_PLUGIN_DIR_ENV,
  CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV
} from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import {
  getFishClaudeShellFunction,
  getPosixClaudeShellFunction
} from '../../../shared/shell/launch/agents/claude-shell-function'
import { runWslSideloadProbe } from './claude-wsl-probe-runner'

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

function hasSetsidWait(): boolean {
  if (process.platform === 'win32') {
    return false
  }
  try {
    execFileSync('setsid', ['--wait', 'true'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

describe('WSL probe process-group lifecycle and terminal account-switch plugin restoration', () => {
  it('terminates stalled probe process groups and grandchildren before releasing active slot credit', async () => {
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
      const localWslRunner = async (spec: WslSpec): Promise<WslResult> => {
        const res = await runProcess({
          program: spec.script !== undefined ? '/bin/sh' : spec.program,
          args:
            spec.script !== undefined
              ? ['-c', spec.script, '--', ...(spec.args ?? [])]
              : [...(spec.args ?? [])],
          cwd: spec.cwd ?? sandbox,
          env: spec.env ? { ...process.env, ...spec.env } : process.env,
          input: '',
          timeoutMs: spec.timeoutMs ?? 5_000,
          maxOutputBytes: spec.maxOutputBytes ?? 8192,
          signal: spec.signal,
          // When util-linux `setsid --wait` is present, exercise the real WSL group barrier; otherwise use runProcess's POSIX group barrier.
          terminationBarrier: hasSetsidWait() ? spec.terminationBarrier : true
        })
        return {
          environmentResolved: true,
          code: res.code,
          stdout: res.stdout,
          stderr: res.stderr,
          timedOut: res.timedOut,
          outputTruncated: res.outputTruncated
        }
      }
      const createTermination = (
        distro: string,
        options?: Parameters<typeof createWslProcessGroupTermination>[1]
      ) =>
        createWslProcessGroupTermination(distro, {
          ...(typeof options === 'object' ? options : {}),
          runTerminationCommand: localWslRunner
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
          const outcome = await runWslSideloadProbe(
            {
              distro: 'work',
              cwd: sandbox,
              program: stallScript,
              args: [],
              env: {},
              timeoutMs: 250,
              maxOutputBytes: 8192,
              configDirToCheck: sandbox
            },
            {
              runWsl: localWslRunner,
              // On macOS without util-linux `setsid --wait`, exercise the POSIX group barrier; on Linux exercise the strict WSL barrier.
              createTermination: (distro, options) =>
                createTermination(
                  distro,
                  hasSetsidWait() ? options : { runTerminationCommand: localWslRunner }
                )
            }
          )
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

      // When `setsid --wait` is unavailable (simulated with an empty PATH), optional WSL probes skip without executing the payload.
      const markerFile = join(sandbox, 'must-not-run.txt')
      const touchScript = join(sandbox, 'touch.sh')
      writeFileSync(touchScript, `#!/bin/sh\necho ran > "${markerFile}"\n`, 'utf8')
      chmodSync(touchScript, 0o755)
      const skippedNoSetsid = await runWslSideloadProbe(
        {
          distro: 'work',
          cwd: sandbox,
          program: touchScript,
          args: [],
          env: { PATH: '/nonexistent' },
          timeoutMs: 250,
          maxOutputBytes: 8192
        },
        {
          runWsl: async (spec) => {
            const res = await runProcess({
              program: '/bin/sh',
              args: [...(spec.args ?? [])],
              cwd: sandbox,
              env: { PATH: '/nonexistent' },
              input: '',
              timeoutMs: 1_000,
              maxOutputBytes: 8192
            })
            return {
              environmentResolved: true,
              code: res.code,
              stdout: res.stdout,
              stderr: res.stderr,
              timedOut: res.timedOut
            }
          },
          createTermination
        }
      )
      expect(skippedNoSetsid.skipped).toBe(true)
      expect(existsSync(markerFile)).toBe(false)

      // Also verify `cancelSideloadProbe` awaits active probe termination before returning so folder removal cannot race.
      const started = Promise.withResolvers<void>()
      let exitedBeforeCancelReturned = false
      const cancelLaunch = {
        command: stallScript,
        cwd: sandbox,
        accountConfigDir: join(sandbox, 'deleting-account'),
        env: {}
      }
      const probePromise = support.probeSideload!(cancelLaunch, async (start, signal) => {
        expect(start()).toBe(true)
        started.resolve()
        await new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              setTimeout(() => {
                exitedBeforeCancelReturned = true
                resolve()
              }, 30)
            },
            { once: true }
          )
        })
        return { code: null, stdout: '', stderr: '', skipped: true }
      })
      await started.promise
      await support.cancelSideloadProbe!(cancelLaunch)
      expect(exitedBeforeCancelReturned).toBe(true)
      await probePromise

      // Also verify the pre-exec configDir guard skips launch when the folder is removed right before exec.
      const missingDir = join(sandbox, 'deleted-profile')
      const skipped = await runWslSideloadProbe(
        {
          distro: 'work',
          cwd: sandbox,
          program: stallScript,
          args: [],
          env: {},
          timeoutMs: 250,
          maxOutputBytes: 8192,
          configDirToCheck: missingDir
        },
        { runWsl: localWslRunner, createTermination }
      )
      expect(skipped.skipped).toBe(true)
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })

  it('wires WSL process-group barriers for both login lookup and probe, strips control output, forwards signal, and skips unresolved default distro', async () => {
    const controller = new AbortController()
    const seenSpecs: WslSpec[] = []
    const runner = vi.fn(async (spec: WslSpec): Promise<WslResult> => {
      seenSpecs.push(spec)
      const marker = (spec.args ?? [])
        .join(' ')
        .match(/__ORCA_WSL_PROCESS_GROUP_[0-9a-f-]+__=/)?.[0]
      return {
        environmentResolved: true,
        code: 1,
        stdout: '',
        stderr: `${marker ?? ''}4242\n${refusal}`,
        timedOut: false
      }
    })
    const res = await runWslSideloadProbe(
      {
        distro: 'work',
        cwd: '/project',
        program: 'claude',
        args: ['--plugin-dir', '/orca/plugin', '--print'],
        env: { CLAUDE_CONFIG_DIR: '/home/qa/.claude' },
        timeoutMs: 15_000,
        maxOutputBytes: 8192,
        configDirToCheck: '/home/qa/.claude',
        signal: controller.signal
      },
      { runWsl: runner }
    )
    expect(res.timedOut).toBe(false)
    expect(res.stderr).toBe(refusal)
    const callSpec = seenSpecs[0]
    expect(callSpec).toMatchObject({
      distro: 'work',
      program: 'sh',
      timeoutMs: 15_000,
      signal: controller.signal
    })
    expect(typeof callSpec?.terminationBarrier).toBe('object')
    expect(typeof callSpec?.loginTerminationBarrier).toBe('object')
    expect(callSpec?.terminationBarrier).not.toBe(callSpec?.loginTerminationBarrier)

    const skippedUnresolved = await runWslSideloadProbe(
      {
        cwd: '/project',
        program: 'claude',
        args: ['--print'],
        env: {},
        timeoutMs: 15_000,
        maxOutputBytes: 8192
      },
      {
        runWsl: runner,
        resolveDefaultDistro: async () => null
      }
    )
    expect(skippedUnresolved.skipped).toBe(true)
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('restores eligible plugins in bash, zsh, and fish, normalizes absolute/relative/Windows paths, and avoids subprocesses when no refusal is active', () => {
    if (process.platform === 'win32') {
      return
    }
    const sandbox = mkdtempSync(join(tmpdir(), 'orca-claude-account-switch-'))
    const fakeBin = join(sandbox, 'bin')
    const homeDir = join(sandbox, 'home')
    const defaultClaudeDir = join(homeDir, '.claude')
    const lockedDir = join(sandbox, 'account-locked')
    const openDir = join(sandbox, 'account-open')
    const customDir = join(sandbox, 'account-custom')
    const userPlugin = join(sandbox, 'user-plugin')
    const viewPlugin = join(sandbox, 'orca-view-plugin')
    const hookPlugin = join(sandbox, 'orca-hook-plugin')
    const pointerFile = join(sandbox, 'selected-host')
    mkdirSync(fakeBin, { recursive: true })
    mkdirSync(defaultClaudeDir, { recursive: true })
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

      const posixScript = [
        getPosixClaudeShellFunction(),
        'echo "1:$(claude)"',
        `printf '%s' '${openDir}' > '${pointerFile}'`,
        'echo "2:$(claude)"',
        `echo "3:$(CLAUDE_CONFIG_DIR='${customDir}' claude)"`,
        `printf '%s' '' > '${pointerFile}'`,
        'echo "4:$(claude)"',
        `printf '%s' '${lockedDir}' > '${pointerFile}'`,
        'echo "5:$(claude)"',
        `echo "6:$(cd '${sandbox}' && CLAUDE_CONFIG_DIR='./account-locked' claude)"`,
        `echo "7:$(CLAUDE_CONFIG_DIR='${homeDir}/../account-locked' claude)"`,
        `echo "8:$(CLAUDE_CONFIG_DIR='${lockedDir}//' claude)"`,
        'echo "OUTER:${CLAUDE_CODE_PLUGIN_DIRS:-}|${ORCA_CLAUDE_CONFIG_DIR:-}"'
      ].join('\n')

      const posixShells = ['/bin/bash', '/bin/zsh'].filter((shellBin) => existsSync(shellBin))
      expect(posixShells.length).toBeGreaterThan(0)
      for (const shellBin of posixShells) {
        writeFileSync(pointerFile, lockedDir)
        const out = execFileSync(shellBin, ['-c', posixScript], {
          env: {
            PATH: `${fakeBin}:/usr/bin:/bin`,
            HOME: homeDir,
            ...launch.env
          },
          encoding: 'utf8'
        })
          .trim()
          .split('\n')

        expect(out[0]).toBe(`1:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(out[1]).toBe(
          `2:CFG=${openDir}|PLUGINS=${userPlugin}:${viewPlugin}|ORCA_CFG=${openDir}`
        )
        expect(out[2]).toBe(
          `3:CFG=${customDir}|PLUGINS=${userPlugin}:${viewPlugin}:${hookPlugin}|ORCA_CFG=${customDir}`
        )
        expect(out[3]).toBe(
          `4:CFG=|PLUGINS=${userPlugin}:${viewPlugin}|ORCA_CFG=${defaultClaudeDir}`
        )
        expect(out[4]).toBe(`5:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(out[5]).toBe(`6:CFG=./account-locked|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(out[6]).toBe(`7:CFG=${homeDir}/../account-locked|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(out[7]).toBe(`8:CFG=${lockedDir}//|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(out[8]).toBe(`OUTER:${userPlugin}|`)
      }

      // Verify Windows-style Git Bash case/slash normalization when refused paths use `;` delimiter.
      const gitBashOut = execFileSync(
        posixShells[0],
        [
          '-c',
          [
            getPosixClaudeShellFunction(),
            `echo "WIN:$(CLAUDE_CONFIG_DIR='C:/Account/Locked///' claude)"`
          ].join('\n')
        ],
        {
          env: {
            PATH: `${fakeBin}:/usr/bin:/bin`,
            HOME: homeDir,
            CLAUDE_CODE_PLUGIN_DIRS: 'C:\\User\\Plugin;C:\\Orca\\ViewPlugin',
            ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: 'C:\\Orca\\ViewPlugin',
            [CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV]: 'c:\\account\\locked'
          },
          encoding: 'utf8'
        }
      ).trim()
      expect(gitBashOut).toBe('WIN:CFG=C:/Account/Locked///|PLUGINS=C:\\User\\Plugin|ORCA_CFG=')

      // Empty refusal state with Windows-shaped hook paths must launch zero `tr` normalization subprocesses.
      const trCountFile = join(sandbox, 'tr-count.txt')
      const countingBin = join(sandbox, 'counting-bin')
      mkdirSync(countingBin, { recursive: true })
      const fakeTr = join(countingBin, 'tr')
      writeFileSync(fakeTr, `#!/bin/sh\necho x >> "${trCountFile}"\nexec /usr/bin/tr "$@"\n`)
      chmodSync(fakeTr, 0o755)
      execFileSync(
        posixShells[0],
        [
          '-c',
          [
            getPosixClaudeShellFunction(),
            'i=0; while [ "$i" -lt 20 ]; do claude >/dev/null; i=$((i + 1)); done'
          ].join('\n')
        ],
        {
          env: {
            PATH: `${countingBin}:${fakeBin}:/usr/bin:/bin`,
            HOME: homeDir,
            ORCA_CLAUDE_HOOK_PLUGIN_DIR: 'C:\\Orca\\HookPlugin'
          },
          encoding: 'utf8'
        }
      )
      expect(existsSync(trCountFile)).toBe(false)

      // Exercise real Fish when installed so block-scoping of env overrides is verified end-to-end.
      const fishBin = ['/opt/homebrew/bin/fish', '/usr/local/bin/fish', '/usr/bin/fish'].find(
        (candidate) => existsSync(candidate)
      )
      if (fishBin) {
        writeFileSync(pointerFile, lockedDir)
        const fishScript = [
          getFishClaudeShellFunction(),
          'echo "1:"(claude)',
          `printf '%s' '${openDir}' > '${pointerFile}'`,
          'echo "2:"(claude)',
          `printf '%s' '' > '${pointerFile}'`,
          'echo "3:"(claude)',
          `printf '%s' '${lockedDir}' > '${pointerFile}'`,
          'echo "4:"(claude)',
          `begin; set -lx CLAUDE_CONFIG_DIR '${lockedDir}//'; echo "5:"(claude); end`,
          'echo "OUTER:$CLAUDE_CODE_PLUGIN_DIRS|$ORCA_CLAUDE_CONFIG_DIR"'
        ].join('\n')
        const fishOut = execFileSync(fishBin, ['--no-config', '-c', fishScript], {
          env: {
            PATH: `${fakeBin}:/usr/bin:/bin`,
            HOME: homeDir,
            ...launch.env
          },
          encoding: 'utf8'
        })
          .trim()
          .split('\n')
        expect(fishOut[0]).toBe(`1:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(fishOut[1]).toBe(
          `2:CFG=${openDir}|PLUGINS=${userPlugin}:${viewPlugin}|ORCA_CFG=${openDir}`
        )
        expect(fishOut[2]).toBe(
          `3:CFG=|PLUGINS=${userPlugin}:${viewPlugin}|ORCA_CFG=${defaultClaudeDir}`
        )
        expect(fishOut[3]).toBe(`4:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(fishOut[4]).toBe(`5:CFG=${lockedDir}//|PLUGINS=${userPlugin}|ORCA_CFG=`)
        expect(fishOut[5]).toBe(`OUTER:${userPlugin}|`)

        const fishStripOut = execFileSync(
          fishBin,
          [
            '--no-config',
            '-c',
            [
              getFishClaudeShellFunction(),
              `begin; set -lx CLAUDE_CONFIG_DIR '${lockedDir}'; echo "STRIP:"(claude); end`,
              `begin; set -lx CLAUDE_CONFIG_DIR '${customDir}'; echo "RESTORE:"(claude); end`,
              'echo "AFTER:$CLAUDE_CODE_PLUGIN_DIRS|$ORCA_CLAUDE_CONFIG_DIR"'
            ].join('\n')
          ],
          {
            env: {
              PATH: `${fakeBin}:/usr/bin:/bin`,
              HOME: homeDir,
              CLAUDE_CONFIG_DIR: openDir,
              ORCA_CLAUDE_INJECTED_CONFIG_DIR: openDir,
              ORCA_CLAUDE_PROFILE_POINTER: pointerFile,
              CLAUDE_CODE_PLUGIN_DIRS: [userPlugin, viewPlugin].join(':'),
              ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: viewPlugin,
              ORCA_CLAUDE_CONFIG_DIR: openDir,
              ORCA_CLAUDE_HOOK_PLUGIN_DIR: hookPlugin,
              [CLAUDE_SIDELOAD_REFUSED_CONFIG_DIRS_ENV]: lockedDir
            },
            encoding: 'utf8'
          }
        )
          .trim()
          .split('\n')
        expect(fishStripOut[0]).toBe(
          `STRIP:CFG=${lockedDir}|PLUGINS=${userPlugin}|ORCA_CFG=${openDir}`
        )
        expect(fishStripOut[1]).toBe(
          `RESTORE:CFG=${customDir}|PLUGINS=${userPlugin}:${viewPlugin}:${hookPlugin}|ORCA_CFG=${openDir}`
        )
        expect(fishStripOut[2]).toBe(`AFTER:${userPlugin}:${viewPlugin}|${openDir}`)
      }
    } finally {
      rmSync(sandbox, { recursive: true, force: true })
    }
  })
})
