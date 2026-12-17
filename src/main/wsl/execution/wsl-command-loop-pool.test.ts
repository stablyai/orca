import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import { WSL_COMMAND_LOOP_ARGV0, WSL_COMMAND_LOOP_SCRIPT } from './wsl-command-loop'
import { createWslCommandLoopPool, type WslCommandLoopPool } from './wsl-command-loop-pool'

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe

type LoopKind = 'answers' | 'silent' | 'unsupported'

// Stand-ins for the loop's wsl.exe: the real loop script under local sh, a guest that never answers
// its self-test (a cold boot outlasting the timeout), and one without base64 (exit 98).
function loopChild(kind: LoopKind, marker: string): ChildProcessWithoutNullStreams {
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

  it('counts self-tests that fail together (one cold boot) as one attempt', async () => {
    const { pool, spawned, setClock } = poolWith(['silent', 'silent', 'answers'])
    expect(await Promise.all([pool.run('true'), pool.run('true')])).toEqual([null, null])
    expect(spawned).toHaveLength(2)
    setClock(1_000)
    const channel = await pool.run('echo third')
    expect(await output(channel!)).toBe('third\n')
  })

  it('never retries a guest that lacks the tools the loop needs', async () => {
    const { pool, spawned, setClock } = poolWith(['unsupported', 'answers'])
    expect(await pool.run('true')).toBeNull()
    setClock(10_000_000)
    expect(await pool.run('true')).toBeNull()
    expect(spawned).toEqual(['unsupported'])
  })
})
