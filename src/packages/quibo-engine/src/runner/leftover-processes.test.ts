import { execFileSync, spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { stopLeftoverProcesses } from './leftover-processes'
import { execProcess } from './orca/orca-cli'

let root: string
let worktree: string
let pids: number[]

/** Its parent exits at once, so the system adopts it like the helpers of a closed dev app. */
function orphan(cwd: string, body = ''): number {
  const stub = `${body};process.stdout.write('up');setInterval(() => {}, 1000)`
  const launcher = `
    const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stub)}],
      { cwd: ${JSON.stringify(cwd)}, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    child.stdout.once('data', () => { console.log(child.pid); process.exit(0) })`
  const pid = Number(execFileSync(process.execPath, ['-e', launcher], { encoding: 'utf8' }))
  pids.push(pid)
  return pid
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'leftovers-'))
  worktree = join(root, 'ticket ñ')
  await mkdir(join(worktree, 'nested'), { recursive: true })
  await mkdir(join(root, 'ticket ñ-2'))
  pids = []
})

afterEach(async () => {
  for (const pid of pids.filter(isRunning)) {
    process.kill(pid, 'SIGKILL')
  }
  await rm(root, { recursive: true, force: true })
})

it.skipIf(process.platform === 'win32')(
  'stops only orphans of the workspace, by force when they ignore SIGTERM',
  async () => {
    const polite = orphan(worktree)
    const stubborn = orphan(worktree, "process.on('SIGTERM', () => {})")
    const sibling = orphan(join(root, 'ticket ñ-2'))
    const otherTicket = orphan(join(worktree, 'nested'))
    const stub = ['-e', 'setInterval(() => {}, 1000)']
    const attached = spawn(process.execPath, stub, { cwd: worktree }).pid!
    pids.push(attached)

    const scope = {
      path: worktree,
      excluding: [join(worktree, 'nested')],
      settleMs: 0,
      graceMs: 500
    }
    const later = { ...scope, since: Date.UTC(2100, 0, 1) }
    expect(await stopLeftoverProcesses(execProcess, later)).toEqual([])
    const stopped = await stopLeftoverProcesses(execProcess, scope)

    expect(stopped.sort()).toEqual([polite, stubborn].sort())
    await expect.poll(() => [polite, stubborn].filter(isRunning)).toEqual([])
    expect([sibling, otherTicket, attached].filter(isRunning)).toHaveLength(3)
  }
)
