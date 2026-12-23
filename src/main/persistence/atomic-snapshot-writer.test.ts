import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as NodeFsPromises from 'node:fs/promises'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AtomicSnapshotWriter } from './atomic-snapshot-writer'

// windows-retry-file-operations imports the named rename binding, so it must be mocked at the module.
const renameMock = vi.hoisted(() => ({ fn: vi.fn<typeof NodeFsPromises.rename>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  renameMock.fn.mockImplementation(actual.rename)
  return { ...actual, rename: renameMock.fn }
})

const eperm = (): Error =>
  Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })

describe('AtomicSnapshotWriter', () => {
  let dir: string
  let file: string

  const tmpFiles = (): string[] =>
    readdirSync(join(dir, 'nested')).filter((name) => name.endsWith('.tmp'))
  // Signal after serialization, while the asynchronous temporary-file write is pending.
  const inFlight = (content: string): { serialize: () => string; started: Promise<void> } => {
    let markStarted = (): void => {}
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    return {
      serialize: () => {
        markStarted()
        return content
      },
      started
    }
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-atomic-writer-'))
    file = join(dir, 'nested', 'snapshot.json')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    renameMock.fn.mockClear()
    rmSync(dir, { recursive: true, force: true })
  })

  it('publishes an async write through a transient Windows rename EPERM', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    renameMock.fn.mockRejectedValueOnce(eperm())
    const writer = new AtomicSnapshotWriter(() => file)

    await writer.write(() => 'async content')

    expect(readFileSync(file, 'utf8')).toBe('async content')
    expect(renameMock.fn).toHaveBeenCalledTimes(2)
    expect(tmpFiles()).toEqual([])
  })

  it('does not retry an async rename after close lands during the Windows backoff', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const writer = new AtomicSnapshotWriter(() => file)
    renameMock.fn.mockImplementationOnce(() => {
      writer.close()
      return Promise.reject(eperm())
    })

    await writer.write(() => 'async content')

    expect(renameMock.fn).toHaveBeenCalledTimes(1)
    expect(existsSync(file)).toBe(false)
    expect(tmpFiles()).toEqual([])
  })

  it('keeps a synchronous save ahead of an older queued snapshot', async () => {
    const writer = new AtomicSnapshotWriter(() => file)
    const pending = writer.write(() => 'queued')
    writer.writeSync(() => 'newest')
    await pending
    expect(readFileSync(file, 'utf8')).toBe('newest')
  })

  it('tracks the last published content when a sync save precedes the rename callback', async () => {
    const writer = new AtomicSnapshotWriter(() => file, { skipUnchanged: true })
    writer.writeSync(() => 'initial')
    renameMock.fn.mockImplementationOnce(async (source, destination) => {
      renameSync(source, destination)
      writer.writeSync(() => 'initial')
    })

    await writer.write(() => 'intermediate')
    expect(readFileSync(file, 'utf8')).toBe('initial')

    await writer.write(() => 'intermediate')
    expect(readFileSync(file, 'utf8')).toBe('intermediate')
  })

  it('keeps the newest writeSync content when an older async write finishes later', async () => {
    const writer = new AtomicSnapshotWriter(() => file)
    const stale = inFlight('stale')
    const pending = writer.write(stale.serialize)
    await stale.started
    writer.writeSync(() => 'newest')
    await pending
    expect(readFileSync(file, 'utf8')).toBe('newest')
    expect(tmpFiles()).toEqual([])
  })

  it('close() stops queued and in-flight async writes from publishing', async () => {
    const writer = new AtomicSnapshotWriter(() => file)
    const queued = vi.fn(() => 'queued')
    const queuedWrite = writer.write(queued)
    writer.close()
    await queuedWrite
    expect(queued).not.toHaveBeenCalled()
    expect(existsSync(file)).toBe(false)

    const other = new AtomicSnapshotWriter(() => file)
    const running = inFlight('in flight')
    const pending = other.write(running.serialize)
    await running.started
    other.close()
    await pending
    expect(existsSync(file)).toBe(false)
    expect(tmpFiles()).toEqual([])
    await other.write(() => 'after close')
    expect(existsSync(file)).toBe(false)
    other.writeSync(() => 'sync after close')
    expect(readFileSync(file, 'utf8')).toBe('sync after close')
  })

  it.skipIf(process.platform === 'win32')('applies fileMode and directoryMode', async () => {
    const writer = new AtomicSnapshotWriter(() => file, { fileMode: 0o600, directoryMode: 0o700 })
    await writer.write(() => 'secret')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(join(dir, 'nested')).mode & 0o777).toBe(0o700)
    expect(tmpFiles()).toEqual([])
  })
})
