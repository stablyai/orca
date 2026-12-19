import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { killSourceControlAgentProcess } from '../text-generation/execution/source-control-agent-termination'
import { createProviderSpawnSpec, supervisedPosixLaunch } from './provider-process-supervisor'
import { closeProviderProcess, rootOnlyProviderClosePolicy } from './provider-process-close'

describe.skipIf(process.platform === 'win32')('Claude credential save during cancellation', () => {
  let dir: string
  let child: ChildProcess | undefined
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'refresh-stop-'))
  })
  afterEach(async () => {
    child?.kill('SIGTERM')
    await rm(dir, { recursive: true, force: true })
  })

  const writer = `
    const fs = require('node:fs')
    const lock = '.claude/.oauth_refresh.lock'
    fs.mkdirSync(lock, { recursive: true })
    setTimeout(() => {
      fs.writeFileSync('saved', 'rotated')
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
})
