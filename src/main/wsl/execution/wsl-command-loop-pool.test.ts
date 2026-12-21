import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import { WSL_COMMAND_LOOP_ARGV0, WSL_COMMAND_LOOP_SCRIPT } from './wsl-command-loop'
import { createWslCommandLoopPool, type WslCommandLoopPool } from './wsl-command-loop-pool'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

type LoopKind = 'answers' | 'silent' | 'unsupported' | 'aborted'

// Stand-ins for the loop's wsl.exe: the real loop script under local sh, a guest that never answers
// its self-test (a cold boot outlasting the timeout), one without base64 (exit 98), and a start
// refused because the connect was cancelled.
function loopChild(kind: LoopKind, marker: string): ChildProcessWithoutNullStreams {
  if (kind === 'aborted') {
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' })
  }
  if (kind === 'answers') {
    return spawn('sh', ['-c', WSL_COMMAND_LOOP_SCRIPT, WSL_COMMAND_LOOP_ARGV0, marker])
  }
  return kind === 'silent'
    ? spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'])
    : spawn('sh', ['-c', 'exit 98'])
}

const pools: WslCommandLoopPool[] = []
afterEach(() => {
  for (const pool of pools.splice(0)) {
    pool.dispose()
  }
})

// Wide enough that a starved CI runner still gets an answering loop's self-test in.
const READY_TIMEOUT_MS = 1_000

/** A loop wsl.exe held until `fifo` is written: then it exits 1, or starts the real loop script. */
function heldLoopChild(fifo: string, marker: string, then: 'exit' | 'answer') {
  const script =
    then === 'exit' ? 'read _ < "$1"; exit 1' : 'read _ < "$1"; exec sh -c "$2" "$3" "$4"'
  return spawn('sh', [
    '-c',
    script,
    'sh',
    fifo,
    WSL_COMMAND_LOOP_SCRIPT,
    WSL_COMMAND_LOOP_ARGV0,
    marker
  ])
}

function fifos(...names: string[]): { paths: string[]; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'wsl-loop-pool-'))
  const paths = names.map((name) => join(dir, name))
  execFileSync('mkfifo', paths)
  return { paths, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function poolWith(kinds: LoopKind[], idleMs = 50) {
  let clock = 0
  const spawned: LoopKind[] = []
  const children: ChildProcessWithoutNullStreams[] = []
  const pool = createWslCommandLoopPool({
    spawnLoop: (marker) => {
      const kind = kinds[Math.min(spawned.length, kinds.length - 1)]
      spawned.push(kind)
      const child = loopChild(kind, marker)
      children.push(child)
      return child
    },
    readyTimeoutMs: READY_TIMEOUT_MS,
    idleMs,
    retryBackoffMs: [1_000, 5_000],
    now: () => clock
  })
  pools.push(pool)
  return { pool, spawned, children, setClock: (ms: number) => (clock = ms) }
}

function output(channel: RemoteCommandChannel): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    channel.on('data', (chunk: Buffer) => (text += chunk.toString()))
    channel.once('close', () => resolve(text))
    channel.once('error', reject)
  })
}

describeOnPosix('WSL command loop pool after a failed self-test', { timeout: 20_000 }, () => {
  it('retries the self-test on a later command once the backoff passes, then uses the loop', async () => {
    const { pool, spawned, setClock } = poolWith(['silent', 'answers'])
    expect(await pool.run('echo first')).toBeNull()
    // Inside the backoff no loop starts: the command runs on its own wsl.exe.
    setClock(999)
    expect(await pool.run('echo early')).toBeNull()
    expect(spawned).toEqual(['silent'])
    setClock(1_000)
    const channel = await pool.run('echo recovered')
    expect(channel).not.toBeNull()
    expect(await output(channel!)).toBe('recovered\n')
    expect(spawned).toEqual(['silent', 'answers'])
  })

  it('stops retrying after the bounded backoff runs out', async () => {
    const { pool, spawned, setClock } = poolWith(['silent'])
    expect(await pool.run('true')).toBeNull()
    setClock(1_000)
    expect(await pool.run('true')).toBeNull()
    setClock(5_999)
    expect(await pool.run('true')).toBeNull()
    setClock(6_000)
    expect(await pool.run('true')).toBeNull()
    expect(spawned).toHaveLength(3)
    setClock(10_000_000)
    expect(await pool.run('true')).toBeNull()
    expect(spawned).toHaveLength(3)
  })

  it('probes with one loop per wave while unverified; the other commands run direct', async () => {
    const { pool, spawned, setClock } = poolWith(['silent', 'silent', 'answers'])
    const wave = (): Promise<unknown[]> =>
      Promise.all(Array.from({ length: 5 }, () => pool.run('true')))
    // Cold first wave, then the wave that reaches the retry: one loop wsl.exe each.
    expect(await wave()).toEqual([null, null, null, null, null])
    expect(spawned).toHaveLength(1)
    setClock(1_000)
    expect(await wave()).toEqual([null, null, null, null, null])
    expect(spawned).toHaveLength(2)
    setClock(6_000)
    const channel = await pool.run('echo third')
    expect(await output(channel!)).toBe('third\n')
  })

  it('keeps using loops when a self-test fails after a later one passed', async () => {
    const { pool, spawned } = poolWith(['answers', 'silent', 'answers'])
    const first = await pool.run('sleep 2; echo first')
    // The first loop is busy, so B (silent) and C start; C passes while B is still waiting.
    const slow = pool.run('echo b')
    const passed = await pool.run('echo c')
    expect(await output(passed!)).toBe('c\n')
    expect(await slow).toBeNull()
    const after = await pool.run('echo after')
    expect(after).not.toBeNull()
    expect(await output(after!)).toBe('after\n')
    expect(spawned.slice(0, 3)).toEqual(['answers', 'silent', 'answers'])
    expect(await output(first!)).toBe('first\n')
  })

  it('resumes loops when a self-test passes after a later-noted failure', async () => {
    // B and C start together; B's wsl.exe ends first (a transient failure that sets a backoff),
    // then C answers. The guest is up, so the backoff no longer applies.
    const held = fifos('b', 'c')
    const [releaseB, releaseC] = held.paths
    let spawns = 0
    const pool = createWslCommandLoopPool({
      spawnLoop: (marker) => {
        spawns += 1
        if (spawns === 1) {
          return loopChild('answers', marker)
        }
        return spawns === 2
          ? heldLoopChild(releaseB, marker, 'exit')
          : heldLoopChild(releaseC, marker, 'answer')
      },
      readyTimeoutMs: 10_000,
      idleMs: 50,
      retryBackoffMs: [1_000],
      now: () => 0
    })
    pools.push(pool)
    try {
      const first = await pool.run('sleep 2; echo first')
      const b = pool.run('echo b')
      const c = pool.run('echo c')
      writeFileSync(releaseB, '\n')
      expect(await b).toBeNull()
      writeFileSync(releaseC, '\n')
      expect(await output((await c)!)).toBe('c\n')
      const after = await pool.run('echo after')
      expect(await output(after!)).toBe('after\n')
      expect(await output(first!)).toBe('first\n')
    } finally {
      held.cleanup()
    }
  })

  it('counts a new loop timing out while a ready loop is reused', async () => {
    const { pool, spawned } = poolWith(['answers', 'silent', 'answers'])
    expect(await output((await pool.run('echo a'))!)).toBe('a\n')
    // One command reuses the idle loop while the next starts B, which never answers.
    const reused = pool.run('echo reused')
    const probe = pool.run('echo b')
    expect(await output((await reused)!)).toBe('reused\n')
    expect(await probe).toBeNull()
    // B's timeout counts: the pool backs off, so the next command runs direct.
    expect(await pool.run('echo later')).toBeNull()
    expect(spawned).toEqual(['answers', 'silent'])
  })

  it('probes with one loop again once every loop has died (a distro restart)', async () => {
    // A long idle period, so the dead loop is retired by the next command, not by its idle timer.
    const { pool, spawned, children } = poolWith(['answers', 'silent'], 60_000)
    expect(await output((await pool.run('echo a'))!)).toBe('a\n')
    children[0].kill()
    await once(children[0], 'close')
    const wave = await Promise.all(Array.from({ length: 5 }, () => pool.run('true')))
    expect(wave).toEqual([null, null, null, null, null])
    expect(spawned).toEqual(['answers', 'silent'])
  })

  it('probes with one loop again after the last loop idled out (the distro may stop meanwhile)', async () => {
    const { pool, spawned, children } = poolWith(['answers', 'silent'])
    expect(await output((await pool.run('echo a'))!)).toBe('a\n')
    // The idle timer ends the loop's stdin; its wsl.exe exits after it left the pool.
    await once(children[0], 'close')
    // Then the distro stops, and the next wave meets a cold boot.
    const wave = await Promise.all(Array.from({ length: 5 }, () => pool.run('true')))
    expect(wave).toEqual([null, null, null, null, null])
    expect(spawned).toEqual(['answers', 'silent'])
  })

  it('writes nothing to a loop whose self-test passes after the pool is disposed', async () => {
    const held = fifos('ready')
    let exited: Promise<unknown[]> | undefined
    const pool = createWslCommandLoopPool({
      spawnLoop: (marker) => {
        const child = heldLoopChild(held.paths[0], marker, 'answer')
        exited = once(child, 'close')
        return child
      },
      readyTimeoutMs: 10_000
    })
    try {
      const pending = pool.run('echo late')
      pool.dispose()
      writeFileSync(held.paths[0], '\n')
      expect(await pending).toBeNull()
      // Its stdin was ended on dispose: the loop reads no command and its wsl.exe exits cleanly.
      expect(await exited).toEqual([0, null])
    } finally {
      held.cleanup()
    }
  })

  it('does not count or keep a refused loop start (cancelled connect, stop fence)', async () => {
    const { pool, spawned } = poolWith(['aborted', 'answers'])
    expect(await pool.run('true')).toBeNull()
    const channel = await pool.run('echo later')
    expect(await output(channel!)).toBe('later\n')
    expect(spawned).toEqual(['aborted', 'answers'])
  })

  it('never retries a guest that lacks the tools the loop needs', async () => {
    const { pool, spawned, setClock } = poolWith(['unsupported', 'answers'])
    expect(await pool.run('true')).toBeNull()
    setClock(10_000_000)
    expect(await pool.run('true')).toBeNull()
    expect(spawned).toEqual(['unsupported'])
  })
})
