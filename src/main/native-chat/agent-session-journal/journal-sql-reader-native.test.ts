import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import { shareNativeJournalReader } from './journal-sql-reader-native-pool'
import { resolveNativeJournalReader } from './journal-sql-reader-native'
import {
  RustJournalReaderWorker,
  type RustReaderChildProcess
} from './journal-sql-reader-rust-worker'

const local = {
  platform: 'darwin' as const,
  arch: 'arm64',
  desktop: true,
  packaged: true,
  appPath: '/orca/app',
  resourcesPath: '/orca/resources',
  release: 'darwin',
  argv: [],
  env: { ORCA_USE_RUST_JOURNAL_READER: '1' }
}

class FakeRustChild extends EventEmitter implements RustReaderChildProcess {
  connected = true
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  stderr = null
  sent: unknown[] = []
  refs = 0

  send(message: unknown): boolean {
    this.sent.push(message)
    return true
  }

  ref(): void {
    this.refs += 1
  }

  unref(): void {
    this.refs -= 1
  }

  kill(): boolean {
    this.exitCode = 0
    this.emit('exit', 0)
    return true
  }
}

class FakeNodeWorker extends EventEmitter implements HostedWorkerThread {
  sent: unknown[] = []
  terminated = false
  unreleasedBytes = 0

  postMessage(message: unknown): void {
    this.sent.push(message)
  }

  ref(): void {}
  unref(): void {}

  terminate(): Promise<number> {
    this.terminated = true
    this.emit('exit', 0)
    return Promise.resolve(0)
  }
}

describe('native journal reader selection and fallback', () => {
  it('selects the staged binary only for opted-in local desktop with an executable', async () => {
    expect(await resolveNativeJournalReader(local, () => true)).toBe(
      join(local.resourcesPath, 'bin', 'orca-journal-reader')
    )
    expect(await resolveNativeJournalReader({ ...local, env: {} }, () => true)).toBeNull()
    expect(await resolveNativeJournalReader(local, () => false)).toBeNull()
    expect(await resolveNativeJournalReader({ ...local, argv: ['--serve'] }, () => true)).toBeNull()
    expect(await resolveNativeJournalReader({ ...local, desktop: false }, () => true)).toBeNull()
    expect(await resolveNativeJournalReader({ ...local, platform: 'win32' }, () => true)).toBeNull()
  })

  it('keeps unsupported native requests in the native process', async () => {
    const rustChild = new FakeRustChild()
    const nodeWorker = new FakeNodeWorker()
    let nodeSpawnCount = 0

    const worker = new RustJournalReaderWorker(
      { filename: '/tmp/domain.db', originalFilename: '/tmp/orig.db' },
      () => {
        nodeSpawnCount += 1
        return nodeWorker
      },
      () => Promise.resolve('/fake/orca-journal-reader'),
      () => rustChild,
      async (child) => {
        child.kill()
      }
    )

    const messages: unknown[] = []
    worker.on('message', (msg) => messages.push(msg))

    //Wait for async binary resolution to spawn Rust child
    await new Promise((resolve) => setImmediate(resolve))
    rustChild.emit('message', { type: 'ready' })
    expect(messages).toEqual([{ type: 'ready' }])

    // Supported database read answered by Rust; Node fallback is never spawned.
    worker.postMessage({
      id: 1,
      operation: { kind: 'database', operation: { kind: 'legacy-absorbed' } }
    })
    expect(rustChild.sent).toHaveLength(1)
    rustChild.emit('message', {
      type: 'database',
      id: 1,
      result: { kind: 'legacy-absorbed', receipt: null, kept: false }
    })
    expect(nodeSpawnCount).toBe(0)
    expect(messages).toHaveLength(2)

    worker.postMessage({ id: 2, operation: { kind: 'future-unknown-op' } })
    const refusal = {
      type: 'failed',
      id: 2,
      error: { name: 'Error', message: 'unsupported', code: 'ORCA_RUST_UNSUPPORTED' }
    }
    rustChild.emit('message', refusal)
    expect(messages.at(-1)).toEqual(refusal)
    expect(nodeSpawnCount).toBe(0)

    // Find folds text with the app's Markdown pipeline, which only Node has.
    const find = {
      id: 3,
      operation: { kind: 'point', request: { operation: { kind: 'find-texts' } } }
    }
    worker.postMessage(find)
    worker.postMessage(find)
    expect(rustChild.sent).toHaveLength(2)
    expect(nodeWorker.sent).toEqual([find, find])
    expect(nodeSpawnCount).toBe(1)
    const seen = messages.length
    nodeWorker.emit('message', { type: 'ready' })
    nodeWorker.emit('message', { type: 'point', id: 3 })
    expect(messages.slice(seen)).toEqual([{ type: 'point', id: 3 }])
    await worker.terminate()
    expect(nodeWorker.terminated).toBe(true)
  })
})

it('stops the Node sidecar when the Rust reader exits after ready', async () => {
  const rustChild = new FakeRustChild()
  const nodeWorker = new FakeNodeWorker()
  const worker = new RustJournalReaderWorker(
    { filename: '/tmp/domain.db', originalFilename: '/tmp/orig.db' },
    () => nodeWorker,
    () => Promise.resolve('/fake/orca-journal-reader'),
    () => rustChild,
    async (child) => {
      child.kill()
    }
  )
  const exits: number[] = []
  worker.on('exit', (code: number) => exits.push(code))

  await new Promise((resolve) => setImmediate(resolve))
  rustChild.emit('message', { type: 'ready' })
  worker.postMessage({
    id: 3,
    operation: { kind: 'point', request: { operation: { kind: 'find-texts' } } }
  })
  expect(nodeWorker.sent).toHaveLength(1)

  rustChild.exitCode = 1
  rustChild.emit('exit', 1)
  expect(nodeWorker.terminated).toBe(true)
  expect(exits).toEqual([1])
})

it('falls back to Node and stops reusing the native binary when Rust exits before ready', async () => {
  const children: FakeRustChild[] = []
  const nodeWorker = new FakeNodeWorker()
  const broken: string[] = []
  let resolveCalls = 0
  const worker = new RustJournalReaderWorker(
    { filename: '/tmp/domain.db', originalFilename: '/tmp/orig.db' },
    () => nodeWorker,
    () => {
      resolveCalls += 1
      return Promise.resolve('/fake/orca-journal-reader')
    },
    () => {
      const child = new FakeRustChild()
      children.push(child)
      return child
    },
    async () => {},
    () => broken.push('/fake/orca-journal-reader')
  )
  const messages: unknown[] = []
  worker.on('message', (msg) => messages.push(msg))
  worker.on('exit', () => messages.push('exit'))

  await new Promise((resolve) => setImmediate(resolve))
  const read = { id: 7, operation: { kind: 'database', operation: { kind: 'legacy-absorbed' } } }
  worker.postMessage(read)
  children[0].exitCode = 1
  children[0].emit('exit', 1)

  expect(nodeWorker.sent).toEqual([read])
  expect(broken).toEqual(['/fake/orca-journal-reader'])
  expect(messages).not.toContain('exit')
  expect(resolveCalls).toBe(1)
  await worker.terminate()
})

it('falls back to Node before the slot deadline when Rust never becomes ready', async () => {
  vi.useFakeTimers()
  try {
    const rustChild = new FakeRustChild()
    const nodeWorker = new FakeNodeWorker()
    let broken = false
    const worker = new RustJournalReaderWorker(
      { filename: '/tmp/domain.db', originalFilename: '/tmp/orig.db' },
      () => nodeWorker,
      () => Promise.resolve('/fake/orca-journal-reader'),
      () => rustChild,
      async (child) => {
        child.kill()
      },
      () => {
        broken = true
      }
    )
    const messages: unknown[] = []
    worker.on('message', (msg) => messages.push(msg))
    const read = { id: 7, operation: { kind: 'database', operation: { kind: 'legacy-absorbed' } } }
    worker.postMessage(read)

    await vi.advanceTimersByTimeAsync(9_999)
    expect(nodeWorker.sent).toEqual([read])
    expect(rustChild.exitCode).toBe(0)
    expect(broken).toBe(true)
    rustChild.emit('message', { type: 'ready' })
    expect(messages).toEqual([])
    await worker.terminate()
  } finally {
    vi.useRealTimers()
  }
})

it('isolates colliding slot request ids when a retired lane is reused', async () => {
  const child = new FakeRustChild()
  let processes = 0
  const open = shareNativeJournalReader(
    () => {
      processes += 1
      return child
    },
    async (process) => {
      process.kill()
    }
  )
  const paths = { filename: '/tmp/domain.db', originalFilename: '/tmp/orig.db' }
  const first = open('reader', paths)
  const second = open('reader', paths)
  const secondReplies: unknown[] = []
  second.on('message', (message) => secondReplies.push(message))
  child.emit('message', { type: 'ready' })
  const operation = { kind: 'import-state', sessionId: 'fixture' }
  first.send({ id: 1, operation })
  second.send({ id: 1, operation })
  first.send({ type: 'shutdown' })
  const replacement = open('reader', paths)
  const replacementReplies: unknown[] = []
  replacement.on('message', (message) => replacementReplies.push(message))
  await Promise.resolve()
  replacement.send({ id: 1, operation })
  expect(processes).toBe(1)
  expect(child.sent).toEqual([
    { id: 1, lane: 0, operation },
    { id: 2, lane: 1, operation },
    { type: 'reset-lane', lane: 0 },
    { id: 3, lane: 0, operation }
  ])
  child.emit('message', { type: 'point', id: 1, result: 'stale' })
  child.emit('message', { type: 'point', id: 3, result: 'replacement' })
  child.emit('message', {
    type: 'database',
    id: 2,
    result: { kind: 'stored-output-prepared', action: 'update', outputBlob: { 0: 1, 1: 255 } }
  })
  expect(secondReplies).toEqual([
    { type: 'ready' },
    {
      type: 'database',
      id: 1,
      result: {
        kind: 'stored-output-prepared',
        action: 'update',
        outputBlob: Uint8Array.of(1, 255)
      }
    }
  ])
  expect(replacementReplies).toEqual([
    { type: 'ready' },
    { type: 'point', id: 1, result: 'replacement' }
  ])
  second.send({ type: 'shutdown' })
  expect(child.exitCode).toBeNull()
  replacement.send({ type: 'shutdown' })
  await Promise.resolve()
  expect(replacement.exitCode).toBe(0)
})

it('keeps Linux desktop on the Node reader', async () => {
  await expect(
    resolveNativeJournalReader({ ...local, platform: 'linux', arch: 'x64' }, () => true)
  ).resolves.toBeNull()
})

it('falls back to Node without forwarding a Rust startup failure frame', async () => {
  const rustChild = new FakeRustChild()
  const nodeWorker = new FakeNodeWorker()
  let broken = false
  const worker = new RustJournalReaderWorker(
    { filename: '/tmp/domain.db', originalFilename: '/tmp/orig.db' },
    () => nodeWorker,
    () => Promise.resolve('/fake/orca-journal-reader'),
    () => rustChild,
    async () => {},
    () => {
      broken = true
    }
  )
  const messages: unknown[] = []
  worker.on('message', (msg) => messages.push(msg))
  await new Promise((resolve) => setImmediate(resolve))
  const read = { id: 7, operation: { kind: 'database', operation: { kind: 'legacy-absorbed' } } }
  worker.postMessage(read)

  rustChild.emit('message', { type: 'failed', error: { message: 'cannot open lane' } })

  expect(messages).toEqual([])
  expect(broken).toBe(true)
  expect(nodeWorker.sent).toEqual([read])
  await worker.terminate()
})
