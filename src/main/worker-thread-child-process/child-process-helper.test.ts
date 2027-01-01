import { on, once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { createRuntimePipeTransport } from '#shared/runtime/runtime-ipc-pipes'
import { Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { launchCopiesPageTables } from './child-process-helper'
import { ChildProcessHelperTransport } from './child-process-helper-transport'
import { WorkerThreadChildProcessHost } from './worker-thread-child-process'
import type { RuntimeIpcEvent } from './runtime-ipc-server'
import type { WorkerThreadChildProcess } from './worker-thread-child-stdin'
import { createWorkerThreadChildProcessTestEntry } from './worker-thread-child-process-worker.test-fixtures'

let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>
const helpers: ChildProcessHelperTransport[] = []

beforeAll(async () => {
  entry = await createWorkerThreadChildProcessTestEntry()
})
afterEach(async () => {
  await Promise.all(helpers.splice(0).map((helper) => helper.terminate()))
  delete process.env.ORCA_HELPER_TEST
})
afterAll(() => entry.dispose())

function createHost(): WorkerThreadChildProcessHost {
  return new WorkerThreadChildProcessHost(() => {
    const helper = new ChildProcessHelperTransport(entry.entryPath, () => {})
    helpers.push(helper)
    return helper
  })
}

function outcome(child: WorkerThreadChildProcess) {
  const chunks: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
  return new Promise<{ code: number | null; stdout: Buffer; error?: Error }>((resolve) => {
    let error: Error | undefined
    child.on('error', (cause: Error) => {
      error = cause
      resolve({ code: null, stdout: Buffer.concat(chunks), error })
    })
    child.on('close', (code: number | null) =>
      resolve({ code, stdout: Buffer.concat(chunks), error })
    )
  })
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))
  } catch {
    return false
  }
}

it('uses a helper only where a launch forks the whole process', () => {
  expect(launchCopiesPageTables('linux', { uv: '1.52.1' })).toBe(true)
  expect(launchCopiesPageTables('linux', { uv: '1.53.0' })).toBe(false)
  expect(launchCopiesPageTables('linux', { uv: '2.0.0' })).toBe(false)
  expect(launchCopiesPageTables('linux', { uv: '1.52.1', bun: '1.5.0' })).toBe(false)
  expect(launchCopiesPageTables('linux', { uv: '1.52.1', electron: '45.8.2' })).toBe(true)
  expect(launchCopiesPageTables('darwin', { uv: '1.52.1' })).toBe(false)
  expect(launchCopiesPageTables('win32', { uv: '1.52.1' })).toBe(false)
})

it.runIf(process.platform === 'linux')(
  'delivers every output byte in order, with the environment and folder of the moment',
  async () => {
    const host = createHost()
    expect(await host.whenReady()).toBe(true)
    process.env.ORCA_HELPER_TEST = 'set after the helper started'
    const env = outcome(
      host.spawn({ program: 'sh', args: ['-c', 'printf "%s|%s" "$ORCA_HELPER_TEST" "$PWD"'] })
    )
    expect((await env).stdout.toString()).toBe(`set after the helper started|${process.cwd()}`)

    const large = await outcome(host.spawn({ program: 'seq', args: ['1', '600000'] }))
    expect(large.code).toBe(0)
    expect(large.stdout.byteLength).toBe(4_088_895)
    expect(large.stdout.subarray(-14).toString()).toBe('599999\n600000\n')
  }
)

it.runIf(process.platform === 'linux')(
  'fails running launches when the helper is killed, then launches from a new one',
  async () => {
    const host = createHost()
    expect(await host.whenReady()).toBe(true)
    const running = host.spawn({ program: 'sleep', args: ['60'] })
    const lost = outcome(running)
    await vi.waitFor(() => expect(running.pid).toBeGreaterThan(1))
    const helperPid = Number(
      /^PPid:\s+(\d+)/m.exec(
        readFileSync(join('/proc', String(running.pid), 'status'), 'utf8')
      )?.[1]
    )
    expect(helperPid).not.toBe(process.pid)
    process.kill(helperPid, 'SIGKILL')
    expect((await lost).error).toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
    process.kill(running.pid!, 'SIGKILL')

    expect(await host.whenReady()).toBe(true)
    expect((await outcome(host.spawn({ program: 'echo', args: ['ok'] }))).stdout.toString()).toBe(
      'ok\n'
    )
  }
)

it.runIf(process.platform === 'linux')(
  'survives a signal to the whole server group and still kills an owned child group',
  async () => {
    const host = createHost()
    expect(await host.whenReady()).toBe(true)
    const child = host.spawn({
      program: 'sh',
      args: ['-c', 'sleep 60 & echo "$PPID $!"; wait'],
      terminationBarrier: true
    })
    const line = await new Promise<string>((resolve) =>
      child.stdout.once('data', (chunk: Buffer) => resolve(chunk.toString()))
    )
    const [helperPid, grandchildPid] = line.trim().split(' ').map(Number)
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
      process.kill(helperPid, signal)
    }
    const terminated = new Promise<void>((resolve) => child.once('group-terminated', resolve))
    expect(child.stopOwnedGroup()).toBe(true)
    await terminated
    expect(isAlive(grandchildPid)).toBe(false)
    expect(isAlive(helperPid)).toBe(true)
  }
)

it.runIf(process.platform === 'linux')(
  'reports a blocked helper as stalled, keeps its running work, and ends it only if it stays blocked',
  async () => {
    const host = createHost()
    expect(await host.whenReady()).toBe(true)
    const running = host.spawn({
      program: 'sh',
      args: ['-c', 'echo "$PPID"; read line; echo done']
    })
    const finished = outcome(running)
    const helperPid = Number(
      await new Promise<string>((resolve) =>
        running.stdout.once('data', (chunk: Buffer) => resolve(chunk.toString()))
      )
    )
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      vi.advanceTimersByTime(60_000)
      expect(host.stalled).toBe(false)

      process.kill(helperPid, 'SIGSTOP')
      const delayed = outcome(host.spawn({ program: 'echo', args: ['late'] }))
      vi.advanceTimersByTime(15_000)
      expect(host.stalled).toBe(true)
      expect(isAlive(helperPid)).toBe(true)
      process.kill(helperPid, 'SIGCONT')
      expect((await delayed).stdout.toString()).toBe('late\n')
      running.stdin.end('\n')
      expect((await finished).stdout.toString()).toBe(`${helperPid}\ndone\n`)

      process.kill(helperPid, 'SIGSTOP')
      const lost = outcome(host.spawn({ program: 'echo', args: ['never'] }))
      vi.advanceTimersByTime(40_000)
      expect((await lost).error).toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
    } finally {
      vi.useRealTimers()
    }
  }
)

it('drops a late send between IPC children on the same launcher thread', async () => {
  const worker = new Worker(entry.entryPath, { workerData: 'runtime-ipc' })
  const threadId = worker.threadId
  async function run(value: string) {
    worker.postMessage({
      type: 'launch',
      program: process.execPath,
      args: [
        '-e',
        "process.once('message', m => { console.error(m.value); process.send(m.value); process.disconnect() })"
      ],
      cwd: process.cwd(),
      env: {},
      stdio: ['ignore', 'ignore', 'pipe', 'ipc']
    })
    worker.postMessage({ type: 'send', message: { value } })
    const messages: unknown[] = []
    let stderr = ''
    for await (const [event] of on(worker, 'message', { close: ['exit'] })) {
      const reply: RuntimeIpcEvent = event
      if (reply.type === 'message') {
        messages.push(reply.message)
      }
      if (reply.type === 'stderr') {
        stderr += Buffer.from(reply.chunk).toString()
      }
      if (reply.type === 'error') {
        throw new Error(reply.error.message)
      }
      if (reply.type === 'idle') {
        return { messages, stderr }
      }
    }
    throw new Error('Launcher exited before idle')
  }
  try {
    expect(await run('first')).toEqual({ messages: ['first'], stderr: 'first\n' })
    worker.postMessage({ type: 'send', message: { value: 'late' } })
    expect(await run('second')).toEqual({ messages: ['second'], stderr: 'second\n' })
    expect(worker.threadId).toBe(threadId)
  } finally {
    await worker.terminate()
  }
})

it('reads a split UTF-8 IPC frame and the next frame in the same chunk', () => {
  const input = new PassThrough()
  const messages: unknown[] = []
  const transport = createRuntimePipeTransport(input, new PassThrough())
  transport.on('message', (message: unknown) => messages.push(message))
  const bytes = Buffer.from('{"text":"🙂"}\n{"id":2}\n')
  input.write(bytes.subarray(0, 11))
  input.end(bytes.subarray(11))
  expect(messages).toEqual([{ text: '🙂' }, { id: 2 }])
})

it('delivers finished replies after a launcher write fails', async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: unknown[] = []
  const transport = createRuntimePipeTransport(input, output, () => {})
  transport.on('message', (message: unknown) => messages.push(message))
  const failed = once(output, 'error')
  output.end()
  transport.send({ ack: 1 })
  await failed
  input.end('{"reply":1}\n')
  expect(messages).toEqual([{ reply: 1 }])
})
