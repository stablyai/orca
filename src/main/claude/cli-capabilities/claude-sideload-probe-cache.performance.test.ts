import { expect, it, vi } from 'vitest'
import { createClaudeCliFlagSupport } from './claude-cli-flag-support'
import { prewarmClaudeTerminalSideload } from '../agent-view/claude-terminal-sideload'

function support(now = () => performance.now()) {
  return createClaudeCliFlagSupport({
    probe: async () => '2.1.325',
    keyOf: async (command, cwd) => `${command}:${cwd}`,
    budgetMs: 1000,
    now
  })
}

it.each([100, 1000])(
  'shares one background policy check across %i launches without holding a waiter per launch',
  async (count) => {
    const flags = support()
    const gate = Promise.withResolvers<void>()
    let runs = 0
    const launch = (index: number) =>
      flags.probeSideload!(
        {
          command: '/bin/claude',
          cwd: `/project/${index}`,
          env: { CLAUDE_CONFIG_DIR: '/account' }
        },
        async () => {
          runs++
          await gate.promise
          return { code: 1, stdout: '', stderr: 'unrelated failure' }
        }
      )
    const first = launch(0)
    let settled = 0
    const duplicates = Array.from({ length: count - 1 }, (_, index) =>
      launch(index + 1).then(() => settled++)
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(settled).toBe(count - 1)
    gate.resolve()
    await Promise.all([first, ...duplicates])
    expect(runs).toBe(1)
  }
)

it('bounds a burst of background account checks and admits a skipped account after the burst', async () => {
  let now = 0
  const flags = support(() => now)
  const gate = Promise.withResolvers<void>()
  let running = 0
  let peak = 0
  let runs = 0
  const run = async () => {
    runs++
    running++
    peak = Math.max(peak, running)
    await gate.promise
    running--
    return { code: 1, stdout: '', stderr: 'unrelated failure' }
  }
  const pending = Promise.all(
    Array.from({ length: 200 }, (_, index) =>
      flags.probeSideload?.(
        {
          command: '/bin/claude',
          cwd: '/project',
          env: { CLAUDE_CONFIG_DIR: `/account/${index}` }
        },
        run
      )
    )
  )
  gate.resolve()
  await pending
  expect(peak).toBe(2)
  expect(runs).toBe(32)
  now = 30_001
  await flags.probeSideload?.(
    { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: '/account/199' } },
    run
  )
  expect(runs).toBe(33)
})

// A distinct account needs one fact for the process lifetime, regardless of other account activity.
it.each([100, 1000])(
  'does not repeat checks while cycling through 33 folders %i times',
  async (count) => {
    const flags = support()
    let runs = 0
    for (let index = 0; index < count; index++) {
      await flags.probeSideload?.(
        {
          command: '/bin/claude',
          cwd: '/project',
          env: { CLAUDE_CONFIG_DIR: `/account/${index % 33}` }
        },
        async () => {
          runs++
          return { code: 1, stdout: '', stderr: 'unrelated failure' }
        }
      )
    }
    expect(runs).toBe(33)
  }
)

it.each([100, 1000])(
  'starts at most 64 subprocesses in any 30 seconds, retries included, across %i launches over 300 folders',
  async (count) => {
    let now = 0
    const flags = support(() => now)
    const startedAt: number[] = []
    // The process starts a moment after its charge, as a cold WSL lookup delays it.
    const attempt = async (start: () => boolean) => {
      if (start()) {
        await new Promise((resolve) => setImmediate(resolve))
        startedAt.push(now)
      }
    }
    const pending: Promise<unknown>[] = []
    for (let index = 0; index < count; index++) {
      now += 100
      pending.push(
        flags.probeSideload!(
          {
            command: '/bin/claude',
            cwd: '/project',
            env: { CLAUDE_CONFIG_DIR: `/a/${index % 300}` }
          },
          async (start) => {
            await attempt(start)
            await attempt(start)
            return { code: 1, stdout: '', stderr: 'unrelated failure' }
          }
        )
      )
      if (index % 10 === 9) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    await Promise.all(pending)
    const busiest = Math.max(
      ...startedAt.map((at) => startedAt.filter((t) => t >= at && t < at + 30_000).length)
    )
    expect(busiest).toBeLessThanOrEqual(64)
    expect(startedAt.length).toBeGreaterThan(count === 1000 ? 64 : 0)
  }
)

it.each([10, 100])(
  'skips %i queued callers after an authoritative refusal and drains live work',
  async (count) => {
    const flags = support()
    const gate = Promise.withResolvers<void>()
    const pending = ['/active/a', '/active/b'].map((account) =>
      flags.probeSideload?.(
        { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: account } },
        async () => {
          await gate.promise
          return { code: 1, stdout: '', stderr: 'unrelated failure' }
        }
      )
    )
    const launch = {
      command: '/bin/claude',
      cwd: '/project',
      env: { CLAUDE_CONFIG_DIR: '/queued' }
    }
    let staleRuns = 0
    let liveRuns = 0
    for (let index = 0; index < count; index++) {
      pending.push(
        flags.probeSideload?.(launch, async () => {
          staleRuns++
          return { code: 1, stdout: '', stderr: '' }
        })
      )
    }
    flags.observeExit(
      launch,
      new Error(
        "--plugin-dir is disabled by your organization's managed settings (disableSideloadFlags)."
      )
    )
    pending.push(
      flags.probeSideload?.({ ...launch, env: { CLAUDE_CONFIG_DIR: '/live' } }, async () => {
        liveRuns++
        return { code: 1, stdout: '', stderr: 'unrelated failure' }
      })
    )
    gate.resolve()
    await Promise.all(pending)
    expect(staleRuns).toBe(0)
    expect(liveRuns).toBe(1)
  }
)

it.each([100, 1000])(
  'caches a missing CLI across %i sequential launches and recovers after the retry window',
  async (count) => {
    let time = 0
    const flags = support(() => time)
    let lookups = 0
    const launch = { command: 'claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: '/missing' } }
    for (let index = 0; index < count; index++) {
      await flags.probeSideload?.(launch, async () => {
        lookups++
        return { code: null, stdout: '', stderr: '', retryAfterMs: 30_000 }
      })
    }
    expect(lookups).toBe(1)
    time += 30_000
    await flags.probeSideload?.(launch, async () => {
      lookups++
      return { code: 1, stdout: '', stderr: 'unrelated failure' }
    })
    expect(lookups).toBe(2)
  }
)

it.each([100, 1000])(
  'truly removes and settles %i invalidated queued checks before active slots free while keeping active slots charged',
  async (count) => {
    const flags = support()
    const gate = Promise.withResolvers<void>()
    let generation = 0
    let staleRuns = 0
    let liveRuns = 0
    let settledStale = 0
    const active = ['/active/a', '/active/b'].map((account) =>
      flags.probeSideload!(
        { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: account } },
        async () => {
          await gate.promise
          return { code: 1, stdout: '', stderr: 'unrelated failure' }
        }
      )
    )
    const stalePromises: Promise<unknown>[] = []
    for (let index = 0; index < count; index++) {
      if (index % 30 === 0) {
        generation++
      }
      const mine = generation
      stalePromises.push(
        flags.probeSideload!(
          {
            command: '/bin/claude',
            cwd: '/project',
            env: { CLAUDE_CONFIG_DIR: `/stale/${index}` }
          },
          async () => {
            staleRuns++
            return { code: 1, stdout: '', stderr: '' }
          },
          () => mine === generation
        ).then(() => {
          settledStale++
        })
      )
    }
    generation++
    // Admitting a live successor after invalidation must retire all prior queued entries immediately.
    const live = flags.probeSideload!(
      { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: '/live' } },
      async () => {
        liveRuns++
        return { code: 1, stdout: '', stderr: 'unrelated failure' }
      },
      () => true
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(settledStale).toBe(count)
    // Active slots remain charged until gate resolves: 2 active + 1 live queued + 29 more = 32 max.
    let extraLiveRuns = 0
    const burst = Array.from({ length: 35 }, (_, index) =>
      flags.probeSideload!(
        { command: '/bin/claude', cwd: '/project', env: { CLAUDE_CONFIG_DIR: `/burst/${index}` } },
        async () => {
          extraLiveRuns++
          return { code: 1, stdout: '', stderr: 'unrelated failure' }
        },
        () => true
      )
    )
    gate.resolve()
    await Promise.all([...active, ...stalePromises, live, ...burst])
    expect(staleRuns).toBe(0)
    expect(liveRuns).toBe(1)
    expect(extraLiveRuns).toBe(29)
  }
)

it.each([10, 100, 1000])(
  'skips all %i queued WSL probes after guest profile removal and launches zero stale guest processes',
  async (count) => {
    const flags = support()
    const gate = Promise.withResolvers<void>()
    let activeLaunched = 0
    let staleLaunched = 0
    const liveProfiles = new Set(['/home/qa/live/a', '/home/qa/live/b'])
    const wslDeps = {
      support: flags,
      resolveCommandOnLocalPath: async () => '/bin/claude',
      runProcess: vi.fn(),
      runWslProbe: vi.fn(async (opts: { configDirToCheck?: string }) => {
        if (opts.configDirToCheck && liveProfiles.has(opts.configDirToCheck)) {
          activeLaunched++
          await gate.promise
        } else {
          staleLaunched++
        }
        return { code: 1, stdout: '', stderr: 'unrelated failure', timedOut: false }
      }),
      folderExists: async () => true,
      wslFolderExists: async (_distro: string | undefined, linuxPath: string) =>
        liveProfiles.has(linuxPath),
      blockedWslDistro: async () => null
    }
    const mkLaunch = (account: string) => ({
      command: 'claude',
      cwd: '/project',
      shell: 'posix' as const,
      wsl: { distro: 'work' },
      env: {
        CLAUDE_CONFIG_DIR: account,
        ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
        ORCA_CLAUDE_CONFIG_DIR: account
      }
    })
    const active = ['/home/qa/live/a', '/home/qa/live/b'].map((dir) =>
      prewarmClaudeTerminalSideload(mkLaunch(dir), wslDeps)
    )
    const removed = Array.from({ length: count }, (_, index) =>
      prewarmClaudeTerminalSideload(mkLaunch(`/home/qa/removed/${index}`), wslDeps)
    )
    // Also exercise explicit account cancellation while queued.
    flags.cancelSideloadProbe?.({
      env: {},
      cwd: '/project',
      hostKey: 'wsl:work',
      accountConfigDir: '/home/qa/removed/0'
    })
    gate.resolve()
    await Promise.all([...active, ...removed])
    expect(activeLaunched).toBe(2)
    expect(staleLaunched).toBe(0)
  }
)

it.each([100, 1000])(
  'keeps stalled WSL 9P folder checks bounded and lets healthy local probes progress when cancelled across %i bursts',
  async (count) => {
    const flags = support()
    const stalledFs = Promise.withResolvers<boolean>()
    let inFlightChecks = 0
    let peakInFlightChecks = 0
    let totalChecks = 0
    let healthyLocalRuns = 0
    const runProcess = vi.fn(async () => {
      healthyLocalRuns++
      return {
        code: 1,
        signal: null,
        stdout: '',
        stderr: 'unrelated failure',
        timedOut: false
      }
    })
    const deps = {
      support: flags,
      resolveCommandOnLocalPath: async () => '/bin/claude',
      runProcess,
      runWslProbe: vi.fn(),
      folderExists: async () => true,
      wslFolderExists: async () => {
        totalChecks++
        inFlightChecks++
        peakInFlightChecks = Math.max(peakInFlightChecks, inFlightChecks)
        const present = await stalledFs.promise
        inFlightChecks--
        return present
      },
      blockedWslDistro: async () => null
    }
    const adverseLaunches = Array.from({ length: count }, (_, index) =>
      prewarmClaudeTerminalSideload(
        {
          command: 'claude',
          cwd: '/project',
          shell: 'posix',
          wsl: { distro: 'work' },
          env: {
            CLAUDE_CONFIG_DIR: `/home/qa/stalled/${index}`,
            ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
            ORCA_CLAUDE_CONFIG_DIR: `/home/qa/stalled/${index}`
          }
        },
        deps
      )
    )
    await new Promise((resolve) => setImmediate(resolve))
    // At most 2 native 9P accesses can be outstanding regardless of burst size.
    expect(peakInFlightChecks).toBe(2)
    expect(inFlightChecks).toBe(2)

    // Cancel both stalled adverse owners while their underlying 9P promises stay hung: all queued
    // probes for the stalled host must drain immediately without extra fs calls, and healthy local probes must run!
    for (const dir of ['/home/qa/stalled/0', '/home/qa/stalled/1']) {
      flags.cancelSideloadProbe?.({
        env: {},
        cwd: '/project',
        hostKey: 'wsl:work',
        accountConfigDir: dir
      })
    }
    await Promise.all(adverseLaunches)
    await prewarmClaudeTerminalSideload(
      {
        command: 'claude',
        cwd: '/project',
        shell: 'posix',
        env: {
          CLAUDE_CONFIG_DIR: '/local/healthy-account',
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
          ORCA_CLAUDE_CONFIG_DIR: '/local/healthy-account'
        }
      },
      deps
    )
    expect(healthyLocalRuns).toBe(1)
    // Underlying stalled 9P calls stay bounded at 2 without spawning extra native fs ops.
    expect(peakInFlightChecks).toBe(2)
    expect(totalChecks).toBe(2)

    stalledFs.resolve(false)
    expect(deps.runWslProbe).not.toHaveBeenCalled()
  }
)

it.each([100, 1000])(
  'releases stalled local filesystem preparation on cancel so healthy local probes run across %i bursts',
  async (count) => {
    const flags = support()
    const stalledLocal = Promise.withResolvers<boolean>()
    let stalledChecks = 0
    let healthyLocalRuns = 0
    const deps = {
      support: flags,
      resolveCommandOnLocalPath: async () => '/bin/claude',
      runProcess: vi.fn(async () => {
        healthyLocalRuns++
        return {
          code: 1,
          signal: null,
          stdout: '',
          stderr: 'unrelated failure',
          timedOut: false
        }
      }),
      runWslProbe: vi.fn(),
      folderExists: async (path: string) => {
        if (path.includes('/hung/')) {
          stalledChecks++
          return stalledLocal.promise
        }
        return true
      },
      wslFolderExists: async () => true,
      blockedWslDistro: async () => null
    }
    const stalledLaunches = Array.from({ length: count }, (_, index) =>
      prewarmClaudeTerminalSideload(
        {
          command: 'claude',
          cwd: '/project',
          shell: 'posix',
          env: {
            CLAUDE_CONFIG_DIR: `/hung/account-${index % 2}`,
            ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
            ORCA_CLAUDE_CONFIG_DIR: `/hung/account-${index % 2}`
          }
        },
        deps
      )
    )
    await new Promise((resolve) => setImmediate(resolve))
    expect(stalledChecks).toBe(2)

    await Promise.all(
      ['/hung/account-0', '/hung/account-1'].map((dir) =>
        flags.cancelSideloadProbe?.({
          env: {},
          cwd: '/project',
          accountConfigDir: dir
        })
      )
    )
    await Promise.all(stalledLaunches)
    await prewarmClaudeTerminalSideload(
      {
        command: 'claude',
        cwd: '/project',
        shell: 'posix',
        env: {
          CLAUDE_CONFIG_DIR: '/local/healthy-after-cancel',
          ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/orca/plugin',
          ORCA_CLAUDE_CONFIG_DIR: '/local/healthy-after-cancel'
        }
      },
      deps
    )
    expect(healthyLocalRuns).toBe(1)
    expect(stalledChecks).toBe(2)
    stalledLocal.resolve(false)
  }
)
