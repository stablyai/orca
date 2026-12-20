import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import {
  startWslCommandLoop,
  WSL_COMMAND_LOOP_ARGV0,
  WSL_COMMAND_LOOP_SCRIPT,
  wslCommandLoopMarker
} from './wsl-command-loop'
import { createWslCommandLoopPool, type WslCommandLoopPool } from './wsl-command-loop-pool'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

type LoopKind = 'answers' | 'silent' | 'exit-1' | 'exit-97' | 'exit-98'

// The real loop script under local sh; a cold guest that never answers; and wsl.exe ending early
// on its own (a terminate gave exit 1 in Windows QA) or by the script's missing-tool exits.
function loopChild(kind: LoopKind, marker: string): ChildProcessWithoutNullStreams {
  if (kind === 'answers') {
    // SIGKILL skips the script's EXIT trap.
    const dir = mkdtempSync(join(tmpdir(), 'wsl-loop-exit-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    return spawn('sh', ['-c', WSL_COMMAND_LOOP_SCRIPT, WSL_COMMAND_LOOP_ARGV0, marker], {
      env: { ...process.env, TMPDIR: dir }
    })
  }
  if (kind === 'silent') {
    return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'])
  }
  return spawn('sh', ['-c', `exit ${kind.slice('exit-'.length)}`])
}

const pools: WslCommandLoopPool[] = []
afterEach(() => {
  for (const pool of pools.splice(0)) {
    pool.dispose()
  }
})

function poolWith(kind: LoopKind, idleMs = 60_000) {
  const children: ChildProcessWithoutNullStreams[] = []
  let notes = 0
  const pool = createWslCommandLoopPool({
    spawnLoop: (marker) => {
      const child = loopChild(kind, marker)
      children.push(child)
      return child
    },
    readyTimeoutMs: 1_000,
    idleMs,
    onUnrequestedLoopExit: () => {
      notes += 1
    }
  })
  pools.push(pool)
  return { pool, children, notes: () => notes }
}

function output(channel: RemoteCommandChannel): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    channel.on('data', (chunk: Buffer) => (text += chunk.toString()))
    channel.once('close', () => resolve(text))
    channel.once('error', reject)
  })
}

describeOnPosix('WSL command loop pool: loop exits nobody asked for', { timeout: 20_000 }, () => {
  it('notes a ready loop whose wsl.exe ends while it idles (a terminate)', async () => {
    const { pool, children, notes } = poolWith('answers')
    expect(await output((await pool.run('echo a'))!)).toBe('a\n')
    const closed = once(children[0], 'close')
    // A distro terminate is abrupt. The local shell traps SIGTERM.
    children[0].kill('SIGKILL')
    await closed
    expect(notes()).toBe(1)
  })

  it('notes a loop whose wsl.exe ends before its self-test answers', async () => {
    const { pool, notes } = poolWith('exit-1')
    expect(await pool.run('true')).toBeNull()
    expect(notes()).toBe(1)
  })

  for (const kind of ['exit-97', 'exit-98'] as const) {
    it(`stays silent for the script's own ${kind} (a guest without the tools)`, async () => {
      const { pool, notes } = poolWith(kind)
      expect(await pool.run('true')).toBeNull()
      expect(notes()).toBe(0)
    })
  }

  it('stays silent for its own self-test timeout kill', async () => {
    const { pool, children, notes } = poolWith('silent')
    expect(await pool.run('true')).toBeNull()
    await once(children[0], 'close')
    expect(notes()).toBe(0)
  })

  it('stays silent for an aborted self-test', async () => {
    const { pool, children, notes } = poolWith('silent')
    const abort = new AbortController()
    const pending = pool.run('true', abort.signal)
    abort.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    await once(children[0], 'close')
    expect(notes()).toBe(0)
  })

  it('stays silent when a caller closes a running command (a command timeout or abort)', async () => {
    const { pool, children, notes } = poolWith('answers')
    const channel = await pool.run('sleep 30')
    const closed = once(children[0], 'close')
    // remote-exec's timeout and abort close the channel; inside a loop that kills the loop alone.
    channel!.close()
    await closed
    expect(notes()).toBe(0)
  })

  it('stays silent for a loop wsl.exe that fails to start', async () => {
    let closed: Promise<void> | undefined
    let notes = 0
    const pool = createWslCommandLoopPool({
      spawnLoop: () => {
        const child = spawn('/nonexistent/orca-wsl-loop-stand-in')
        // Listen from the start: under bun, 'close' follows the spawn error before run() returns.
        // Not events.once: it rejects on the 'error' this child is meant to emit.
        closed = new Promise((resolve) => child.once('close', () => resolve()))
        return child
      },
      onUnrequestedLoopExit: () => {
        notes += 1
      }
    })
    pools.push(pool)
    expect(await pool.run('true')).toBeNull()
    await closed
    expect(notes).toBe(0)
  })

  it('stays silent for an idle retire and for dispose', async () => {
    const idle = poolWith('answers', 20)
    expect(await output((await idle.pool.run('echo a'))!)).toBe('a\n')
    await once(idle.children[0], 'close')
    expect(idle.notes()).toBe(0)
    const disposed = poolWith('answers')
    expect(await output((await disposed.pool.run('echo b'))!)).toBe('b\n')
    const closed = once(disposed.children[0], 'close')
    disposed.pool.dispose()
    await closed
    expect(disposed.notes()).toBe(0)
  })

  it('still notes a terminate when kill() and end() land after wsl.exe exited, before close', async () => {
    const marker = wslCommandLoopMarker()
    const child = loopChild('answers', marker)
    const loop = startWslCommandLoop(child, marker)
    let notes = 0
    loop.onUnrequestedExit(() => {
      notes += 1
    })
    await loop.ready
    // The loop's own stop requests (a timeout, the idle timer) race the terminate's exit.
    child.once('exit', () => {
      loop.kill()
      loop.end()
    })
    const closed = once(child, 'close')
    process.kill(child.pid!, 'SIGKILL')
    await closed
    expect(notes).toBe(1)
  })
})
