import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as ProcessHostModule from '@orca/process-host'
import type { WorkerThreadChildRequest } from '../worker-thread-child-process/worker-thread-child-process-protocol'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { workerSpawn, mainSpawn } = vi.hoisted(() => ({
  workerSpawn: vi.fn(),
  mainSpawn: vi.fn()
}))

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHostModule>()),
  spawnProcess: mainSpawn
}))
vi.mock('./provider-worker-thread-host', () => ({
  spawnProcessOnProviderWorkerThread: workerSpawn,
  canSpawnOnProviderWorkerThread: () => true
}))

import { WorkerThreadChildProcess } from '../worker-thread-child-process/worker-thread-child-process'
import { runAgentModelCatalogListing } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { spawnManagedProviderProcess } from './managed-provider-process'
import { awaitProviderChildSpawn } from './provider-child'
import { resolveProviderSpawner } from './provider-worker-child-process'
import { ProviderStdioWriteQueue } from './provider-stdio-write-queue'
import {
  createWorkerThreadChildProcessTestEntry,
  createWorkerThreadChildProcessTestHost
} from '../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'

let requests: WorkerThreadChildRequest[]
let child: WorkerThreadChildProcess
const hostPlatform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  requests = []
  mainSpawn.mockReset()
  workerSpawn.mockReset().mockImplementation(() => {
    child = new WorkerThreadChildProcess(3, (request) => {
      requests.push(request)
      return true
    })
    return child
  })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: hostPlatform })
})

const output = (text: string): Uint8Array => new TextEncoder().encode(text)
// What an agent wrote before exiting (0x61) and after it (0x62).
const BEFORE_EXIT = 256 * 1024
const AFTER_EXIT = 512 * 1024
const writtenAroundExit = (): Buffer =>
  Buffer.concat([Buffer.alloc(BEFORE_EXIT, 0x61), Buffer.alloc(AFTER_EXIT, 0x62)])

describe('agent launches on the Windows provider worker', () => {
  it('runs a model listing on the worker without creating the agent on main', async () => {
    const listing = runAgentModelCatalogListing(
      { command: 'claude', args: ['--print'], stdin: 'list models\n' },
      { site: 'claude-model-catalog-probe', platform: 'win32', inheritedEnv: {} }
    )

    expect(workerSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ program: 'claude', args: ['--print'] })
    )
    expect(mainSpawn).not.toHaveBeenCalled()
    child.receive({ type: 'spawn', id: 3, pid: 4141 })
    await vi.waitFor(() => expect(requests).toContainEqual(expect.objectContaining({ ack: 1 })))
    child.receive({ type: 'stdin-written', id: 3, ack: 1 })
    child.receive({ type: 'stdout', id: 3, chunk: output('{"models":') })
    child.receive({ type: 'stdout', id: 3, chunk: output('[]}\n') })
    child.receive({ type: 'exit', id: 3, code: 0, signal: null })
    child.receive({ type: 'close', id: 3, code: 0, signal: null })

    await expect(listing).resolves.toBe('{"models":[]}\n')
    expect(requests).toContainEqual(
      expect.objectContaining({ type: 'stdin-write', id: 3, data: 'list models\n' })
    )
    expect(requests).toContainEqual({ type: 'stdin-end', id: 3 })
  })

  it('knows the agent pid once the worker reports the spawn', async () => {
    const managed = spawnManagedProviderProcess(
      { command: 'claude', args: [] },
      { site: 'claude-structured-session', platform: 'win32', inheritedEnv: {} }
    )
    const pid = awaitProviderChildSpawn(managed.child).then(() => managed.child.pid)
    // The worker reports the spawn after the launch call returns.
    await new Promise((resolve) => setImmediate(resolve))
    child.receive({ type: 'spawn', id: 3, pid: 4141 })

    await expect(pid).resolves.toBe(4141)
    child.receive({ type: 'exit', id: 3, code: 0, signal: null })
    child.receive({ type: 'close', id: 3, code: 0, signal: null })
    await managed.exitPromise
  })

  it('reports a listing whose agent could not start on the worker as a spawn failure', async () => {
    const listing = runAgentModelCatalogListing(
      { command: 'claude', args: [] },
      { site: 'claude-model-catalog-probe', platform: 'win32', inheritedEnv: {} }
    )

    child.receive({
      type: 'spawn-error',
      id: 3,
      error: { message: 'spawn claude ENOENT', code: 'ENOENT' }
    })

    await expect(listing).rejects.toMatchObject({ reason: 'spawn' })
  })

  it('closes a child whose reader paused stdout with output still buffered', async () => {
    const agent = resolveProviderSpawner(undefined)!({ program: 'claude', args: [] })
    let text = ''
    agent.stdout!.on('data', (chunk: Buffer) => {
      text += chunk.toString()
      agent.stdout!.pause()
    })
    let closed = false
    agent.on('close', () => {
      closed = true
    })
    child.receive({ type: 'spawn', id: 3, pid: 4141 })
    child.receive({ type: 'stdout', id: 3, chunk: output('first-') })
    await vi.waitFor(() => expect(text).toBe('first-'))
    child.receive({ type: 'stdout', id: 3, chunk: output('second') })
    child.receive({ type: 'exit', id: 3, code: 0, signal: null })
    child.receive({ type: 'close', id: 3, code: 0, signal: null })

    await vi.waitFor(() => expect(closed).toBe(true))
    expect(text).toBe('first-second')
  })

  it('credits the worker for output only once the reader has room for it', async () => {
    const agent = resolveProviderSpawner(undefined)!({ program: 'claude', args: [] })
    const credits = (): number[] =>
      requests.flatMap((request) => (request.type === 'output-consumed' ? [request.bytes] : []))
    child.receive({ type: 'spawn', id: 3, pid: 4141 })

    child.receive({ type: 'stdout', id: 3, chunk: new Uint8Array(64 * 1024) })
    child.receive({ type: 'stdout', id: 3, chunk: new Uint8Array(1024) })
    expect(credits()).toEqual([])

    agent.stdout!.resume()
    await vi.waitFor(() => expect(credits()).toEqual([65 * 1024]))
  })

  it('stops holding the worker for a reader that destroyed its stream', async () => {
    const agent = resolveProviderSpawner(undefined)!({ program: 'claude', args: [] })
    child.receive({ type: 'spawn', id: 3, pid: 4141 })
    child.receive({ type: 'stdout', id: 3, chunk: new Uint8Array(64 * 1024) })

    agent.stdout!.destroy()
    child.receive({ type: 'stdout', id: 3, chunk: new Uint8Array(1024) })

    await vi.waitFor(() =>
      expect(requests).toContainEqual({ type: 'discard-output', id: 3, stream: 'stdout' })
    )
    expect(requests).toContainEqual({
      type: 'output-consumed',
      id: 3,
      stream: 'stdout',
      bytes: 64 * 1024
    })
    expect(requests).toContainEqual({
      type: 'output-consumed',
      id: 3,
      stream: 'stdout',
      bytes: 1024
    })
  })

  it('lets an exited agent reach EOF while its reader stays paused', async () => {
    const agent = resolveProviderSpawner(undefined)!({ program: 'claude', args: [] })
    const received: Buffer[] = []
    agent.stdout!.on('data', (chunk: Buffer) => received.push(chunk))
    agent.stdout!.pause()
    let atClose: Buffer | null = null
    agent.on('close', () => {
      atClose = Buffer.concat(received)
    })
    // As the worker does: it reads a stream only while less than 256 KiB of it is uncredited.
    let posted = 0
    const uncredited = (): number =>
      requests.reduce(
        (left, request) => (request.type === 'output-consumed' ? left - request.bytes : left),
        posted
      )
    const readUnlessPaused = (byte: number, bytes: number): boolean => {
      for (let read = 0; read < bytes; read += 64 * 1024) {
        if (uncredited() >= 256 * 1024) {
          return false
        }
        child.receive({ type: 'stdout', id: 3, chunk: new Uint8Array(64 * 1024).fill(byte) })
        posted += 64 * 1024
      }
      return true
    }
    child.receive({ type: 'spawn', id: 3, pid: 4141 })

    expect(readUnlessPaused(0x61, BEFORE_EXIT)).toBe(true)
    expect(uncredited()).toBe(BEFORE_EXIT)
    child.receive({ type: 'exit', id: 3, code: 0, signal: null })
    expect(readUnlessPaused(0x62, AFTER_EXIT)).toBe(true)
    child.receive({ type: 'close', id: 3, code: 0, signal: null })

    await vi.waitFor(() => expect(atClose).not.toBeNull())
    expect(atClose!.equals(writtenAroundExit())).toBe(true)
  })
})

describe('agent stdin writes on the Windows provider worker', () => {
  const startAgent = () => {
    const agent = resolveProviderSpawner(undefined)!({ program: 'agent', args: [] })
    child.receive({ type: 'spawn', id: 3, pid: 4141 })
    agent.on('error', () => {})
    agent.stdin!.on('error', () => {})
    return agent
  }
  const writeOutcome = (agent: ReturnType<typeof startAgent>, line: string) => {
    const outcome: { done: boolean; error?: Error | null } = { done: false }
    agent.stdin!.write(line, (error) => Object.assign(outcome, { done: true, error }))
    return outcome
  }
  const ackOf = (line: string): number => {
    const request = requests.find((sent) => sent.type === 'stdin-write' && sent.data === line)
    return request?.type === 'stdin-write' ? request.ack! : -1
  }

  it('fails a write the agent pipe refused', async () => {
    const agent = startAgent()
    const outcome = writeOutcome(agent, 'one\n')

    child.receive({
      type: 'stdin-written',
      id: 3,
      ack: ackOf('one\n'),
      error: { message: 'write EPIPE', code: 'EPIPE', syscall: 'write' }
    })

    await vi.waitFor(() => expect(outcome.done).toBe(true))
    expect(outcome.error).toMatchObject({ code: 'EPIPE' })
  })

  it('fails a pending write when its worker is lost, not on another child error', async () => {
    const agent = startAgent()
    const outcome = writeOutcome(agent, 'one\n')

    child.receive({ type: 'error', id: 3, error: { message: 'kill EPERM', code: 'EPERM' } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(outcome.done).toBe(false)

    child.receive({
      type: 'error',
      id: 3,
      error: { message: 'worker lost', code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' }
    })
    await vi.waitFor(() => expect(outcome.done).toBe(true))
    expect(outcome.error).toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
  })
})

describe('agent output through a real process worker', () => {
  let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>
  let host: ReturnType<typeof createWorkerThreadChildProcessTestHost>
  beforeAll(async () => {
    entry = await createWorkerThreadChildProcessTestEntry()
    host = createWorkerThreadChildProcessTestHost(entry.entryPath)
    host.releaseOutput()
  }, 60_000)
  afterAll(async () => {
    await host.dispose()
    await entry.dispose()
  })
  const startAgent = (script: string, ...args: string[]) => {
    workerSpawn.mockImplementation((spec) => host.spawn(spec))
    return resolveProviderSpawner(undefined)!({
      program: process.execPath,
      args: ['-e', script, ...args]
    })
  }

  // Starts a real child through the worker, and process creation can take seconds on Windows.
  it('delivers every chunk, then end, then close, to a reader that pauses after each', async () => {
    const agent = startAgent(
      "process.stdout.write('a-'); setTimeout(() => process.stdout.write('b-'), 200); setTimeout(() => process.stdout.write('c'), 400)"
    )
    const events: string[] = []
    let text = ''
    agent.stdout!.on('data', (chunk: Buffer) => {
      text += chunk.toString()
      events.push('data')
      agent.stdout!.pause()
    })
    agent.stdout!.on('end', () => events.push('end'))
    const closed = new Promise<void>((resolve) => agent.on('close', () => resolve()))

    await closed
    expect(text).toBe('a-b-c')
    expect(events.slice(-1)).toEqual(['end'])
  }, 60_000)

  // Starts a real child through the worker, and process creation can take seconds on Windows.
  it('keeps stderr flowing while unread stdout holds its own credit', async () => {
    const agent = startAgent(
      "process.stdout.write(Buffer.alloc(256 * 1024, 120), () => process.stderr.write('marker')); setInterval(() => {}, 1000)"
    )
    let stderr = ''
    agent.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const closed = new Promise<void>((resolve) => agent.on('close', () => resolve()))
    try {
      await vi.waitFor(() => expect(stderr).toBe('marker'), { timeout: 30_000, interval: 50 })
    } finally {
      agent.kill()
      await closed
    }
  }, 60_000)

  // The agent writes 256 KiB and exits. A detached grandchild that inherited its stdout writes
  // 512 KiB more, only once the test has seen the adapter's exit (its go file), and ends within 20 s.
  const EXITS_WITH_OUTPUT_UNREAD = `
    const { spawn } = require('node:child_process')
    const more = [
      "const fs = require('node:fs')",
      'const wait = setInterval(() => fs.existsSync(process.argv[1]) && (clearInterval(wait), process.stdout.write(Buffer.alloc(512 * 1024, 98))), 20)',
      'setTimeout(() => process.exit(0), 20000).unref()'
    ].join(';')
    process.stdout.write(Buffer.alloc(256 * 1024, 97), () => {
      spawn(process.execPath, ['-e', more, process.argv[1]], { stdio: 'inherit', detached: true }).unref()
    })
  `

  // Starts a real child and grandchild through the worker, and process creation can take seconds on Windows.
  it('closes a child that exits while its paused reader holds output credit', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-agent-output-'))
    const go = join(directory, 'go')
    try {
      const agent = startAgent(EXITS_WITH_OUTPUT_UNREAD, go)
      const received: Buffer[] = []
      agent.stdout!.on('data', (chunk: Buffer) => received.push(chunk))
      // As ACP's pauseReading does; this reader never resumes.
      agent.stdout!.pause()
      agent.once('exit', () => writeFileSync(go, ''))
      const atClose = new Promise<Buffer>((resolve) =>
        agent.on('close', () => resolve(Buffer.concat(received)))
      )

      expect((await atClose).equals(writtenAroundExit())).toBe(true)
    } finally {
      rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  }, 30_000)

  // Starts a real child through the worker, and process creation can take seconds on Windows.
  // The agent reads nothing until its go file exists, then reads stdin to EOF; it ends within 30 s regardless.
  const READS_STDIN_ON_GO = `
    const fs = require('node:fs')
    const wait = setInterval(() => fs.existsSync(process.argv[1]) && (clearInterval(wait), process.stdin.resume()), 20)
    setTimeout(() => process.exit(0), 30000).unref()
  `

  // Starts a real child through the worker, and process creation can take seconds on Windows.
  it('holds a stdin write queue at its limit until the agent reads', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-agent-stdin-'))
    const go = join(directory, 'go')
    const agent = startAgent(READS_STDIN_ON_GO, go)
    const closed = new Promise<void>((resolve) => agent.on('close', () => resolve()))
    const queue = new ProviderStdioWriteQueue(agent.stdin!, 1024 * 1024, () => {}, {
      capacity: () => new Error('queue full'),
      closed: () => new Error('stdin closed')
    })
    const line = `${'x'.repeat(256 * 1024 - 1)}\n`
    const accepted: Promise<void>[] = []
    let refusedAt = 0
    try {
      // Unread lines stay counted, so the fifth no longer fits under the 1 MiB limit.
      for (let attempt = 1; attempt <= 6 && refusedAt === 0; attempt++) {
        const write = queue.write(line)
        const refused = await Promise.race([
          write.then(
            () => false,
            (error: Error) => error.message === 'queue full'
          ),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 0))
        ])
        if (refused) {
          refusedAt = attempt
        } else {
          accepted.push(write)
        }
      }
      expect(refusedAt).toBe(5)

      writeFileSync(go, '')
      await Promise.all(accepted)
    } finally {
      queue.close(new Error('test done'))
      agent.kill()
      await closed
      rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  }, 30_000)

  // Starts a real child through the worker, and process creation can take seconds on Windows.
  it('rejects a stdin write once the agent has exited', async () => {
    const agent = startAgent('process.exit(0)')
    agent.on('error', () => {})
    agent.stdin!.on('error', () => {})
    await new Promise<void>((resolve) => agent.once('exit', () => resolve()))
    const queue: ProviderStdioWriteQueue = new ProviderStdioWriteQueue(
      agent.stdin!,
      1024 * 1024,
      (error) => queue.close(error),
      { capacity: () => new Error('queue full'), closed: () => new Error('stdin closed') }
    )

    await expect(queue.write('after exit\n')).rejects.toBeInstanceOf(Error)
  }, 30_000)

  // The agent exits at once, leaving a detached grandchild that holds only its stderr. The
  // grandchild leaves once its go file exists, and within 60 s regardless (past the test's timeout).
  const EXITS_HOLDING_STDERR = `
    const { spawn } = require('node:child_process')
    const hold = "const fs = require('node:fs'); setInterval(() => fs.existsSync(process.argv[1]) && process.exit(0), 20); setTimeout(() => process.exit(0), 60000)"
    spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: ['ignore', 'ignore', 'inherit'], detached: true }).unref()
  `

  // Starts a real child and grandchild through the worker, and process creation can take seconds on Windows.
  it('ends stdout as the agent exits while a descendant still holds stderr', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-agent-output-'))
    const go = join(directory, 'go')
    try {
      const agent = startAgent(EXITS_HOLDING_STDERR, go)
      const events: string[] = []
      agent.stdout!.resume()
      agent.stderr!.resume()
      const stdoutEnded = new Promise<void>((resolve) =>
        agent.stdout!.once('end', () => {
          events.push('stdout end')
          resolve()
        })
      )
      const closed = new Promise<void>((resolve) =>
        agent.once('close', () => {
          events.push('close')
          resolve()
        })
      )

      await stdoutEnded
      writeFileSync(go, '')
      await closed
      expect(events).toEqual(['stdout end', 'close'])
    } finally {
      writeFileSync(go, '')
      rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  }, 30_000)
})
