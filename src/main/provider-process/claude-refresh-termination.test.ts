import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as journal from './provider-ownership-journal'
import { wslClaudeRefreshCommand } from '../text-generation/execution/wsl-claude-refresh-command'
import { DirectProviderStop } from './direct-provider-stop'
import { DirectProviderChild } from './direct-provider-child'
import { LegacyProviderChild } from './legacy-provider-child'
import { createFakeSpawnedChild } from '../../shared/__fixtures__/fake-spawned-child'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { killSourceControlAgentProcess } from '../text-generation/execution/source-control-agent-termination'
import { createProviderSpawnSpec, supervisedPosixLaunch } from './provider-process-supervisor'
import { closeProviderProcess, rootOnlyProviderClosePolicy } from './provider-process-close'

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof fs>()
  return { ...real, lstat: vi.fn(real.lstat) }
})

describe.skipIf(process.platform === 'win32')('Claude credential save during cancellation', () => {
  let dir: string
  let child: ChildProcess | undefined
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'refresh-stop-'))
  })
  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.mocked(fs.lstat).mockReset()
    child?.kill('SIGTERM')
    await rm(dir, { recursive: true, force: true })
  })

  const writer = `
    const fs = require('node:fs')
    const lock = '.claude/.oauth_refresh.lock'
    fs.mkdirSync(lock, { recursive: true })
    setTimeout(() => {
      fs.writeFileSync('saved', 'rotated')
      if (process.env.EXIT_AFTER_SAVE) process.exit(23)
      if (!process.env.ABANDON) fs.rmdirSync(lock)
    }, 300)
    process.stdout.write('exchanged')
    setTimeout(() => process.exit(1), 10000)
  `

  it.each(['supervisor', 'helper', 'managed'])('lets a %s save before signaling', async (route) => {
    const launch = { command: process.execPath, args: ['-e', writer], cwd: dir }
    const env = { HOME: dir, CLAUDE_CODE_ENTRYPOINT: 'orca' }
    const spec = createProviderSpawnSpec(launch, env, 'linux', {
      ownerExecutable: process.execPath
    })
    const program =
      route === 'supervisor'
        ? supervisedPosixLaunch(
            launch,
            { ...env, HOME: join(dir, 'other'), CLAUDE_CONFIG_DIR: '.claude' },
            { sigtermGraceMs: 0 }
          )
        : { ...launch, env }
    const running = spawn(program.command, program.args, { cwd: dir, env: program.env })
    child = running
    const exitPromise = once(running, 'exit').then(() => {})
    await once(running.stdout, 'data')
    if (route === 'helper') {
      await killSourceControlAgentProcess(
        Object.assign(running, { claudeRefreshLock: spec.claudeRefreshLock })
      )
    } else if (route === 'managed') {
      await closeProviderProcess({
        child: running,
        exitPromise,
        rootVerdict: () => (running.signalCode || running.exitCode !== null ? 'exited' : 'live'),
        supervised: true,
        claudeRefreshLock: spec.claudeRefreshLock,
        policy: { ...rootOnlyProviderClosePolicy(true), signalSupervisorOnClose: true },
        terminateTree: async () => null
      })
    } else {
      running.kill('SIGTERM')
    }
    await exitPromise
    expect(running.signalCode).toBe(route === 'helper' ? 'SIGKILL' : 'SIGTERM')
    expect(await readFile(join(dir, 'saved'), 'utf8')).toBe('rotated')
  })

  // Allow two child launches and the full one-second lock deadline, but catch a stuck waiter early.
  it('protects a fresh abandoned lock only up to the deadline and skips a stale one', async () => {
    const lock = join(dir, '.claude', '.oauth_refresh.lock')
    for (const stale of [false, true]) {
      const running = spawn(process.execPath, ['-e', writer], { cwd: dir, env: { ABANDON: '1' } })
      child = running
      const exited = once(running, 'exit')
      await once(running.stdout, 'data')
      if (stale) {
        await utimes(lock, new Date(0), new Date(0))
      }
      await killSourceControlAgentProcess(Object.assign(running, { claudeRefreshLock: lock }))
      await exited
      expect(running.signalCode).toBe('SIGKILL')
      expect((await stat(lock)).isDirectory()).toBe(true)
      const saved = join(dir, 'saved')
      if (stale) {
        await expect(stat(saved)).rejects.toMatchObject({ code: 'ENOENT' })
      } else {
        expect(await readFile(saved, 'utf8')).toBe('rotated')
        await rm(saved)
      }
    }
  }, 4000)

  // Include native compilation and process startup before the gated cancellation.
  it('cancels a gated native launch before publication can release it', async () => {
    const binary = join(dir, 'provider-exec')
    execFileSync('cc', [
      '-std=c11',
      '-O2',
      resolve(__dirname, '../../../native/provider-exec/provider-exec.c'),
      '-o',
      binary
    ])
    const spec = createProviderSpawnSpec(
      {
        command: process.execPath,
        args: ['-e', "require('fs').writeFileSync('ran','yes')"],
        cwd: dir
      },
      { CLAUDE_CONFIG_DIR: dir },
      process.platform,
      { agentId: 'claude', ownerExecutable: binary, lifetime: 'one-shot' }
    )
    await mkdir(join(dir, '.oauth_refresh.lock'))
    const held = Promise.withResolvers<void>()
    const published = Promise.withResolvers<void>()
    const publish = journal.publishProviderOwnership
    vi.spyOn(journal, 'providerOwnershipDirectory').mockReturnValue(join(dir, 'journal'))
    vi.spyOn(journal, 'publishProviderOwnership').mockImplementationOnce(async (...args) => {
      const ownership = await publish(...args)
      published.resolve()
      await held.promise
      return ownership
    })
    const owner = spawn(spec.program, spec.args, {
      cwd: dir,
      env: spec.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe', 'pipe']
    })
    child = owner
    const running = new DirectProviderChild(owner, spec, 'test-boot')
    running.on('error', () => {})
    await Promise.race([published.promise, running.ready])
    const stopped = killSourceControlAgentProcess(
      Object.assign(running, { supervised: true, claudeRefreshLock: spec.claudeRefreshLock })
    )
    held.resolve()
    await expect(running.ready).rejects.toThrow(/canceled/)
    await stopped
    await expect(stat(join(dir, 'ran'))).rejects.toMatchObject({ code: 'ENOENT' })
  }, 15000)

  it.each(['sleep', 'pending'])('stops all polling on exit during %s', async (stage) => {
    const info = await fs.lstat(dir)
    const read = Promise.withResolvers<typeof info>()
    const probe = vi
      .mocked(fs.lstat)
      .mockClear()
      .mockImplementation(() => read.promise)
    const running = createFakeSpawnedChild()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const exit = Promise.withResolvers<void>()
    let exited = false
    const stopped =
      stage === 'sleep'
        ? killSourceControlAgentProcess(Object.assign(running, { claudeRefreshLock: dir }))
        : closeProviderProcess({
            child: running,
            exitPromise: exit.promise,
            claudeRefreshLock: dir,
            rootVerdict: () => (exited ? 'exited' : 'live'),
            policy: rootOnlyProviderClosePolicy(false),
            terminateTree: async () => null
          })
    if (stage === 'sleep') {
      read.resolve(info)
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.getTimerCount()).toBe(2)
    }
    exited = true
    exit.resolve()
    running.emit('exit', 0, null)
    await stopped
    expect(vi.getTimerCount()).toBe(0)
    read.resolve(info)
    await vi.advanceTimersByTimeAsync(2000)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('guards a save that starts after stdin EOF but before forced reap', async () => {
    const lock = join(dir, '.oauth_refresh.lock')
    const running = spawn(
      process.execPath,
      [
        '-e',
        `
      const fs = require('fs')
      process.stdin.resume()
      process.stdin.on('end', () => {
        fs.mkdirSync('.oauth_refresh.lock')
        setTimeout(() => {
          fs.writeFileSync('saved', 'rotated')
          fs.rmdirSync('.oauth_refresh.lock')
        }, 300)
      })
      process.stdout.write('ready')
      setTimeout(() => {}, 10000)
    `
      ],
      { cwd: dir }
    )
    child = running
    await once(running.stdout, 'data')
    await closeProviderProcess({
      child: running,
      exitPromise: once(running, 'exit').then(() => {}),
      rootVerdict: () => (running.signalCode ? 'exited' : 'live'),
      claudeRefreshLock: lock,
      policy: { gracefulExitMs: 150, forcedExitMs: 1000 },
      terminateTree: async () => {
        running.kill('SIGKILL')
        return null
      }
    })
    expect(await readFile(join(dir, 'saved'), 'utf8')).toBe('rotated')
  })

  it('shares a single wait across parent, supervisor and reap-now', async () => {
    const launch = { command: process.execPath, args: ['-e', writer], cwd: dir }
    const env = { HOME: dir, CLAUDE_CODE_ENTRYPOINT: 'orca', ABANDON: '1' }
    const spec = createProviderSpawnSpec(launch, env, 'linux', {
      ownerExecutable: process.execPath
    })
    const program = supervisedPosixLaunch(launch, env)
    const raw = spawn(program.command, program.args, { cwd: dir, env: program.env })
    child = raw
    const running = new LegacyProviderChild(raw, spec)
    const exitPromise = once(running, 'exit').then(() => {})
    await once(running.stdout, 'data')
    const start = performance.now()
    await closeProviderProcess({
      child: running,
      exitPromise,
      rootVerdict: () => (running.leaderExited ? 'exited' : 'live'),
      supervised: true,
      briefGraceMs: 50,
      claudeRefreshLock: spec.claudeRefreshLock,
      policy: { ...rootOnlyProviderClosePolicy(true), signalSupervisorOnClose: true },
      terminateTree: async () => null
    })
    expect(performance.now() - start).toBeLessThan(1750)
    expect(await readFile(join(dir, 'saved'), 'utf8')).toBe('rotated')
  })

  it('retains the real exit without sending a delayed group signal', async () => {
    const launch = {
      command: process.execPath,
      args: ['-e', writer],
      cwd: dir
    }
    const program = supervisedPosixLaunch(launch, {
      HOME: dir,
      CLAUDE_CODE_ENTRYPOINT: 'orca',
      EXIT_AFTER_SAVE: '1'
    })
    const args = [...program.args]
    const script = args.indexOf('-e') + 1
    args[script] = `
      const send = process.kill
      process.kill = (pid, signal) => {
        if (pid < 0 && signal) require('fs').writeFileSync('signalled', signal)
        return send(pid, signal)
      }
    ${args[script]}`
    const running = spawn(program.command, args, { cwd: dir, env: program.env })
    child = running
    const exited = once(running, 'exit')
    await once(running.stdout, 'data')
    running.kill('SIGTERM')
    expect(await exited).toEqual([23, null])
    await expect(stat(join(dir, 'signalled'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['before', 'during'])('reaps a helper spawned %s the owner-loss probe', async (when) => {
    const provider = `
      const start = () => require('node:child_process').spawn('/bin/sleep', ['60'], { stdio: 'ignore' })
      const helper = ${when === 'before' ? 'start()' : 'null'}
      process.stdin.once('data', () => {
        require('node:fs').writeSync(1, String((helper ?? start()).pid))
        process.exit(23)
      })
      process.stdout.write('ready')
    `
    const program = supervisedPosixLaunch(
      { command: process.execPath, args: ['-e', provider] },
      { HOME: dir },
      { agentId: 'claude', ownerDeathFd: 3 }
    )
    program.args[program.args.indexOf('-e') + 1] += `
      require('node:fs/promises').lstat = () => {
        child.stdin.write('exit')
        return new Promise(() => {})
      }
    `
    const running = spawn(program.command, program.args, {
      cwd: dir,
      env: program.env,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe']
    })
    child = running
    const exited = once(running, 'exit')
    await once(running.stdout, 'data')
    const reported = once(running.stdout, 'data')
    running.stdio[3]?.destroy()
    const [pid] = await reported
    expect(await exited).toEqual([23, null])
    expect(() => process.kill(Number(pid), 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }))
  })

  it.each(['unknown', 'post-exit'])('refuses a recycled group with %s membership', async (age) => {
    const program = supervisedPosixLaunch(
      {
        command: process.execPath,
        args: ['-e', "process.stdin.once('data', () => process.exit(23))"]
      },
      { HOME: dir, CLAUDE_CODE_ENTRYPOINT: 'orca' }
    )
    const args = [...program.args]
    args[args.indexOf('-e') + 1] += `
      require('node:fs/promises').lstat = () => {
        child.stdin.write('exit')
        return new Promise(() => {})
      }
      if (${age === 'post-exit'}) {
        const list = require('node:child_process')
        const read = list.execFileSync
        list.execFileSync = (...args) => providerExited
          ? child.pid + ' ' + (child.pid + 1) + ' Fri Jan 1 00:00:00 2100'
          : read(...args)
      }
      process.kill = (pid, signal) => {
        if (pid === -child.pid && signal === 0) return true
        if (pid === child.pid && signal === 0) throw Object.assign(new Error(), { code: 'ESRCH' })
        process.exit(99)
      }
      process.emit('SIGTERM')
    `
    const running = spawn(program.command, args, { cwd: dir, env: program.env })
    child = running
    expect(await once(running, 'exit')).toEqual([1, null])
  })

  it('waits before forwarding owner EOF to a legacy session', async () => {
    const launch = {
      command: process.execPath,
      args: [
        '-e',
        `
      process.stdin.resume()
      process.stdin.on('end', () => process.exit(0))
      ${writer}
    `
      ],
      cwd: dir
    }
    const program = supervisedPosixLaunch(
      launch,
      { HOME: dir },
      { agentId: 'claude', ownerDeathFd: 3 }
    )
    const running = spawn(program.command, program.args, {
      cwd: dir,
      env: program.env,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe']
    })
    child = running
    const exited = once(running, 'exit')
    await once(running.stdout, 'data')
    running.stdio[3]?.destroy()
    await exited
    expect(await readFile(join(dir, 'saved'), 'utf8')).toBe('rotated')
  })

  it('preserves a save on loss of the direct watcher', async () => {
    const spec = createProviderSpawnSpec(
      { command: process.execPath, args: ['-e', writer], cwd: dir },
      { HOME: dir },
      'linux',
      { agentId: 'claude', lifetime: 'one-shot', ownerExecutable: process.execPath }
    )
    const running = spawn(spec.command, ['-e', writer], { cwd: dir })
    child = running
    const exited = once(running, 'exit')
    await once(running.stdout, 'data')
    const stop = new DirectProviderStop(
      spec,
      () => undefined,
      () => running.kill('SIGKILL')
    )
    stop.ownerLost(
      false,
      () => running.stdin.end(),
      () => running.kill('SIGTERM')
    )
    await exited
    expect(await readFile(join(dir, 'saved'), 'utf8')).toBe('rotated')
  })

  it.skipIf(process.platform !== 'linux')(
    'checks the quoted guest config relative to the WSL launch directory',
    async () => {
      const config = "guest's config"
      const lock = join(dir, config, '.oauth_refresh.lock')
      await mkdir(lock, { recursive: true })
      const script = wslClaudeRefreshCommand([['CLAUDE_CONFIG_DIR', config]])
      await fs.writeFile(join(dir, 'sleep'), '#!/bin/sh\necho waiting\nrmdir "$LOCK"\n', {
        mode: 0o755
      })
      const running = spawn('/bin/sh', ['-c', script], {
        cwd: dir,
        env: { HOME: join(dir, 'wrong'), PATH: `${dir}:/usr/bin:/bin`, LOCK: lock }
      })
      child = running
      let output = ''
      running.stdout.on('data', (chunk) => {
        output += chunk
      })
      expect(await once(running, 'close')).toEqual([0, null])
      expect(output).toBe('waiting\n')
    }
  )
})
