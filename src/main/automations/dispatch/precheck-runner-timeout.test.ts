import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { processGroupExists } from '@orca/process-host/process-tree-termination'
import { killLocalPrecheckProcessTree, runAutomationPrecheck } from './precheck-runner'

const directories: string[] = []
const strays: number[] = []

afterEach(() => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})

// The root exits at once; a detached grandchild (outside its job or process group) keeps the
// inherited pipes open well past the timeout, as a descendant a tree kill missed would.
const ORPHAN_HOLDING_PIPES = `
const { spawn } = require('node:child_process')
const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
  stdio: 'inherit',
  detached: true
})
process.stdout.write('grandchild:' + grandchild.pid + '\\n')
grandchild.unref()
`

// Waits out the precheck's own 10 s timeout, which leaves room for slow process creation under load.
it('settles a timed-out precheck whose exited root left descendants holding its pipes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-precheck-'))
  directories.push(directory)
  const script = join(directory, 'orphan.cjs')
  writeFileSync(script, ORPHAN_HOLDING_PIPES)

  const result = await runAutomationPrecheck({
    precheck: { command: `"${process.execPath}" "${script}"`, timeoutSeconds: 10 },
    target: { type: 'local', cwd: tmpdir() }
  })
  const pid = /grandchild:(\d+)/.exec(JSON.stringify(result))?.[1]
  if (pid) {
    strays.push(Number(pid))
  }

  expect(pid).toBeDefined()
  expect(JSON.stringify(result)).toContain('Precheck timed out after 10s.')
}, 60_000)

// A member of the root's process group ignores SIGTERM, so only the SIGKILL escalation ends it. It
// either holds the pipes after the root exits, or leaves them to a root that SIGTERM ends.
const sigtermIgnoringGroupMember = (holdsPipes: boolean): string => `
const { spawn } = require('node:child_process')
const member = spawn(
  process.execPath,
  ['-e', "process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000)"],
  { stdio: '${holdsPipes ? 'inherit' : 'ignore'}' }
)
process.stdout.write('member:' + member.pid + '\\n')
${holdsPipes ? 'member.unref()' : 'setInterval(() => {}, 1000)'}
`

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Waits out the precheck's 5 s timeout and its 2 s SIGKILL escalation, after real shell and node launches.
it.skipIf(process.platform === 'win32').each([true, false])(
  'SIGKILLs a group member that ignored SIGTERM before the timed-out precheck settles (holds pipes: %s)',
  async (holdsPipes) => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-precheck-'))
    directories.push(directory)
    const script = join(directory, 'group-member.cjs')
    writeFileSync(script, sigtermIgnoringGroupMember(holdsPipes))
    const kill = vi.spyOn(process, 'kill')
    try {
      const result = await runAutomationPrecheck({
        precheck: { command: `"${process.execPath}" "${script}"`, timeoutSeconds: 5 },
        target: { type: 'local', cwd: tmpdir() }
      })
      expect(kill.mock.calls.some(([pid, signal]) => pid < 0 && signal === 'SIGKILL')).toBe(true)
      // Not a stray to kill later: the test proves it gone, and its own 60 s lifetime bounds a failure.
      const pid = Number(/member:(\d+)/.exec(JSON.stringify(result))?.[1])

      expect(pid).toBeGreaterThan(0)
      expect(JSON.stringify(result)).toContain('Precheck timed out after 5s.')
      await vi.waitFor(() => expect(isRunning(pid)).toBe(false), { timeout: 10_000, interval: 100 })
    } finally {
      kill.mockRestore()
    }
  },
  30_000
)

// A member of the root's group ignores SIGTERM and keeps the pipes. It leaves on its own once its
// ready file is gone (released, or the test folder removed), and within 30 s regardless.
const GROUP_MEMBER_LEAVING_ON_RELEASE = `
const { spawn } = require('node:child_process')
const member = spawn(
  process.execPath,
  ['-e', [
    "const fs = require('node:fs')",
    "process.on('SIGTERM', () => {})",
    'fs.writeFileSync(process.argv[1], "")',
    'setInterval(() => fs.existsSync(process.argv[1]) || process.exit(0), 20)',
    'setTimeout(() => process.exit(0), 30000)'
  ].join(';'), process.argv[2]],
  { stdio: 'inherit' }
)
member.unref()
`

// Polls on real time: vi.waitFor and expect.poll advance the fake clock, which could run the SIGKILL escalation early.
async function untilReal(check: () => boolean): Promise<void> {
  // ast-grep-ignore: test-no-polling-loop -- vi.waitFor and expect.poll would move the fake clock under test
  for (let poll = 0; poll < 200 && !check(); poll++) {
    // ast-grep-ignore: test-no-real-time-wait -- the fixture's processes run on real time, not the fake clock
    await sleep(50)
  }
  expect(check()).toBe(true)
}

// Real shell and node launches; fake timers stand in for the timeout and the SIGKILL escalation.
it.skipIf(process.platform === 'win32')(
  'never SIGKILLs a group id once the group it named is gone',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-precheck-'))
    directories.push(directory)
    const [script, ready] = ['member.cjs', 'ready'].map((name) => join(directory, name))
    writeFileSync(script, GROUP_MEMBER_LEAVING_ON_RELEASE)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const forward = process.kill.bind(process)
    let fixtureGroup: number | undefined
    // SIGTERM and group checks reach the OS; a SIGKILL to the fixture's group is only recorded, since
    // by then its id may name another group.
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (signal === 'SIGTERM' && pid < 0) {
        fixtureGroup ??= pid
      }
      return signal === 'SIGKILL' && pid === fixtureGroup ? true : forward(pid, signal)
    })
    try {
      const result = runAutomationPrecheck({
        precheck: {
          command: `"${process.execPath}" "${script}" "${ready}"`,
          timeoutSeconds: 60
        },
        target: { type: 'local', cwd: tmpdir() }
      })
      await untilReal(() => existsSync(ready))
      vi.advanceTimersByTime(60_000)
      const group = Number(kill.mock.calls.find(([, signal]) => signal === 'SIGTERM')?.[0])
      expect(group).toBeLessThan(0)

      // POSIX settles once the escalation sees the group gone, so the member leaves first.
      rmSync(ready)
      await untilReal(() => !processGroupExists(-group))
      vi.advanceTimersByTime(5_000)
      expect(JSON.stringify(await result)).toContain('Precheck timed out after 60s.')
      expect(kill).not.toHaveBeenCalledWith(group, 'SIGKILL')
    } finally {
      kill.mockRestore()
      vi.useRealTimers()
    }
  },
  30_000
)

const hostPlatform = process.platform
const noSuchGroup = (): Error => Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })

// Simulated signals: whether each group check finds the id, after SIGTERM's own answer. An id
// found again after the group was seen gone stands for a reused id.
it.each([
  ['SIGTERM finds the group already gone', { sigtermGone: true, checks: [] }, false],
  [
    'a check sees the group gone before its id is reused',
    { sigtermGone: false, checks: [true, false] },
    false
  ],
  ['the group outlives SIGTERM', { sigtermGone: false, checks: [] }, true]
])('POSIX escalation: %s', (_case, { sigtermGone, checks }, sigkilled) => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
  vi.useFakeTimers()
  const found = [...checks]
  const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
    if ((signal === 'SIGTERM' && sigtermGone) || (signal === 0 && found.shift() === false)) {
      throw noSuchGroup()
    }
    return true
  })
  try {
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null,
      signalCode: null,
      kill: () => true
    })
    killLocalPrecheckProcessTree(child)
    vi.advanceTimersByTime(5_000)

    expect(kill.mock.calls.some(([, signal]) => signal === 'SIGKILL')).toBe(sigkilled)
  } finally {
    kill.mockRestore()
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: hostPlatform })
  }
})
