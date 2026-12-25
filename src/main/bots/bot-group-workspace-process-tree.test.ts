import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as proofMod from './workspace-stop-proof'

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    return (err as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

it.skipIf(process.platform === 'win32')(
  'rejects root-pipe-only EOF when a non-inherited-pipe grandchild survives for 120ms and proves full tree exit with zero late write',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ws-tree-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const workFile = join(dir, 'work.txt')
    const pidFile = join(dir, 'grand.pid')
    writeFileSync(workFile, 'seed-before-stop|')

    // Spawn real 3-level pure-Node process tree (parent -> child -> grandchild with stdio:'ignore' non-inherited pipe)
    // Grandchild sleeps 120ms and appends 'late-grandchild-write' unless terminated
    const grandScript = `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setTimeout(()=>{fs.appendFileSync(${JSON.stringify(workFile)},'late-grandchild-write');},120);`
    const childScript = `const {spawn}=require('node:child_process');const g=spawn(process.execPath,['-e',${JSON.stringify(grandScript)}],{stdio:'ignore'});g.unref();setTimeout(()=>{},5000);`
    const parentScript = `const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:'pipe'});setTimeout(()=>{},5000);`

    const parent = spawn(process.execPath, ['-e', parentScript], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true
    })
    const pgid = parent.pid!
    onTestFinished(() => {
      try {
        process.kill(-pgid, 'SIGKILL')
      } catch {
        /* already exited */
      }
    })

    // Wait until grandchild has written its PID (proving all 3 levels are live)
    let grandPid = 0
    await vi.waitFor(
      () => {
        const raw = readFileSync(pidFile, 'utf8').trim()
        expect(Number(raw)).toBeGreaterThan(0)
        grandPid = Number(raw)
      },
      { timeout: 3_000, interval: 10 }
    )
    expect(grandPid).toBeGreaterThan(0)
    expect(isAlive(grandPid)).toBe(true)

    // Capture BEFORE killing root parent, then kill ONLY root parent (root exits + root pipe EOF), while grandchild stays alive!
    let closed = false
    const fakeChild = {
      generation: 'l3-gen-1',
      fence: 1,
      phase: 'ready' as const,
      exitObservation: () =>
        closed
          ? {
              close: {
                processExit: { root: 'exited' as const, workload: 'exited' as const },
                inheritedPipeOnly: true,
                pgid,
                descendantPids: [grandPid]
              }
            }
          : {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const capture = proofMod.captureWorkspaceExit(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      fakeChild as never,
      'sess-l3',
      'op-l3',
      1,
      'scope-l3'
    )
    expect(capture).toBeTruthy()
    process.kill(parent.pid!, 'SIGKILL')
    await new Promise<void>((resolve) => parent.once('exit', () => resolve()))
    expect(isAlive(grandPid)).toBe(true)
    closed = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    proofMod.observeWorkspaceExit(fakeChild as never, 'sess-l3', 'op-l3')
    // MUST REJECT false pipe-EOF verdict while grandchild is still alive!
    expect(capture!.verified()).toBe(false)
    capture!.release()

    // Now kill the entire process group (-pgid) BEFORE the 120ms timer fires
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {
      /* already gone */
    }
    await vi.waitFor(() => expect(isAlive(grandPid)).toBe(false), { timeout: 2_000, interval: 10 })
    expect(isAlive(grandPid)).toBe(false)

    // Verify process tree exited helper + observeWorkspaceExit now pass ONLY after full tree death
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const verifyProcessTreeExited = (proofMod as Record<string, unknown>)
      .verifyProcessTreeExited as
      | ((opts: { pgid?: number; pids?: readonly number[] }) => boolean)
      | undefined
    expect(typeof verifyProcessTreeExited).toBe('function')
    expect(verifyProcessTreeExited!({ pgid, pids: [parent.pid!, grandPid] })).toBe(true)

    let closed2 = false
    const realExitedChild = {
      generation: 'l3-gen-2',
      fence: 1,
      phase: 'ready' as const,
      exitObservation: () =>
        closed2
          ? {
              close: {
                processExit: { root: 'exited' as const, workload: 'exited' as const },
                pgid,
                descendantPids: [grandPid]
              }
            }
          : {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    const capture2 = proofMod.captureWorkspaceExit(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
      realExitedChild as never,
      'sess-l3',
      'op-l3-2',
      1,
      'scope-l3'
    )
    expect(capture2).toBeTruthy()
    closed2 = true
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
    proofMod.observeWorkspaceExit(realExitedChild as never, 'sess-l3', 'op-l3-2')
    expect(capture2!.verified()).toBe(true)
    capture2!.release()

    // Wait past 150ms to prove ZERO late write occurred after confirmed exit
    // ast-grep-ignore: test-no-real-time-wait -- waits past the 120ms real OS grandchild timer to verify zero late write after process-group kill
    await new Promise((r) => setTimeout(r, 150))
    expect(readFileSync(workFile, 'utf8')).toBe('seed-before-stop|')
  }
)

it('uses win32 positive-PID probing without negative pgid signals', async () => {
  const seenPids: number[] = []
  const esrch = Object.assign(new Error('not found'), { code: 'ESRCH' })
  const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    seenPids.push(Number(pid))
    if (Number(pid) === 51002) {
      throw eperm
    }
    throw esrch
  })
  onTestFinished(() => killSpy.mockRestore())

  expect(
    proofMod.verifyProcessTreeExited({
      pgid: 51001,
      pids: [51001, 51003],
      platform: 'win32'
    })
  ).toBe(true)
  expect(seenPids.every((pid) => pid > 0)).toBe(true)

  expect(
    proofMod.verifyProcessTreeExited({
      pgid: 51001,
      pids: [51001, 51002],
      platform: 'win32'
    })
  ).toBe(false)

  await expect(
    proofMod.verifyPersistedProcessHandleDead(
      { pid: 51001, pgid: 51001, startedAt: '1700000000000', command: 'win32:1700000000000' },
      'win32'
    )
  ).resolves.toBe(true)
  expect(seenPids.every((pid) => pid > 0)).toBe(true)
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test double exercising workspace boundary.
it('treats POSIX EPERM as alive, ESRCH as dead, and parses LC_ALL=C ps output', () => {
  const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  const esrch = Object.assign(new Error('not found'), { code: 'ESRCH' })
  const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    if (Number(pid) === -61001) {
      throw eperm
    }
    throw esrch
  })
  onTestFinished(() => killSpy.mockRestore())

  expect(proofMod.verifyProcessTreeExited({ pgid: 61001, pids: [61001], platform: 'linux' })).toBe(
    false
  )
  expect(proofMod.verifyProcessTreeExited({ pgid: 61002, pids: [61002], platform: 'linux' })).toBe(
    true
  )

  expect(
    proofMod.parsePosixPsIdentity('  4242 Mon Dec 25 12:34:56 2026 /usr/local/bin/node worker.js\n')
  ).toEqual({
    pgid: 4242,
    startedAt: 'Mon Dec 25 12:34:56 2026',
    command: '/usr/local/bin/node worker.js'
  })
  expect(proofMod.parsePosixPsIdentity('4242 invalid-locale-date /bin/node')).toBeNull()
})

it('refuses to probe remote SSH or WSL owner PIDs on the local host', async () => {
  const killSpy = vi.spyOn(process, 'kill')
  onTestFinished(() => killSpy.mockRestore())

  expect(
    proofMod.localNativeOwnerPid({
      location: { executionHostId: 'local', wslDistro: null },
      lease: { ownerProcess: { hostId: 'local', pid: 12345 } }
    })
  ).toBe(12345)
  expect(
    proofMod.localNativeOwnerPid({
      location: { executionHostId: 'ssh:remote-box', wslDistro: null },
      lease: { ownerProcess: { hostId: 'ssh:remote-box', pid: 12345 } }
    })
  ).toBeUndefined()
  expect(
    proofMod.localNativeOwnerPid({
      location: { executionHostId: 'local', wslDistro: 'Ubuntu' },
      lease: { ownerProcess: { hostId: 'local', pid: 12345 } }
    })
  ).toBeUndefined()

  await expect(
    proofMod.verifyPersistedProcessHandleDead({
      pid: 12345,
      pgid: 12345,
      startedAt: 'Mon Dec 25 12:34:56 2026',
      command: 'node',
      hostId: 'ssh:remote-box',
      wslDistro: null
    })
  ).resolves.toBe(false)
  await expect(
    proofMod.verifyPersistedProcessHandleDead({
      pid: 12345,
      pgid: 12345,
      startedAt: 'Mon Dec 25 12:34:56 2026',
      command: 'node',
      hostId: 'local',
      wslDistro: 'Ubuntu'
    })
  ).resolves.toBe(false)
  expect(killSpy).not.toHaveBeenCalled()
})
