import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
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
    ? spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    : spawn('sh', ['-c', 'exit 98'])
}

const pools: WslCommandLoopPool[] = []
afterEach(() => {
  for (const pool of pools.splice(0)) {
    pool.dispose()
  }
})

function poolWith(kinds: LoopKind[]) {
  let clock = 0
  const spawned: LoopKind[] = []
  const pool = createWslCommandLoopPool({
    spawnLoop: (marker) => {
      const kind = kinds[Math.min(spawned.length, kinds.length - 1)]
      spawned.push(kind)
      return loopChild(kind, marker)
    },
    readyTimeoutMs: 200,
    idleMs: 50,
    retryBackoffMs: [1_000, 5_000],
    now: () => clock
  })
  pools.push(pool)
  return { pool, spawned, setClock: (ms: number) => (clock = ms) }
}

function output(channel: RemoteCommandChannel): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ''
    channel.on('data', (chunk: Buffer) => (text += chunk.toString()))
    channel.once('close', () => resolve(text))
    channel.once('error', reject)
  })
}

describeOnPosix('WSL command loop pool after a failed self-test', () => {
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
    const first = await pool.run('sleep 1; echo first')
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
    const dir = mkdtempSync(join(tmpdir(), 'wsl-loop-pool-'))
    const [releaseB, releaseC] = ['b', 'c'].map((name) => join(dir, name))
    execFileSync('mkfifo', [releaseB, releaseC])
    let spawns = 0
    const pool = createWslCommandLoopPool({
      spawnLoop: (marker) => {
        spawns += 1
        if (spawns === 1) {
          return loopChild('answers', marker)
        }
        const script =
          spawns === 2 ? 'read _ < "$1"; exit 1' : 'read _ < "$1"; exec sh -c "$2" "$3" "$4"'
        const fifo = spawns === 2 ? releaseB : releaseC
        return spawn('sh', [
          '-c',
          script,
          'sh',
          fifo,
          WSL_COMMAND_LOOP_SCRIPT,
          WSL_COMMAND_LOOP_ARGV0,
          marker
        ])
      },
      readyTimeoutMs: 10_000,
      idleMs: 50,
      retryBackoffMs: [1_000],
      now: () => 0
    })
    pools.push(pool)
    try {
      const first = await pool.run('sleep 1; echo first')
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
      rmSync(dir, { recursive: true, force: true })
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
