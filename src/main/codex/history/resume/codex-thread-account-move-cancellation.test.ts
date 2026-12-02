import * as fs from 'node:fs'
import * as files from 'node:fs/promises'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { assertMatchingExistingTarget } from '../rollouts/codex-rollout-comparison'
import { assertCodexThreadAccountDestination } from './codex-thread-account-move'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof files>()
  return { ...actual, open: vi.fn(actual.open) }
})

let fixtureDirectory: string | undefined
afterEach(async () => {
  vi.resetAllMocks()
  if (fixtureDirectory) {
    await rm(fixtureDirectory, { recursive: true, force: true })
  }
})

it.each(['source', 'destination', 'before opening'])(
  'stops digest reads when cancellation occurs at %s',
  async (abortAt) => {
    fixtureDirectory = await realpath(await mkdtemp(join(tmpdir(), 'orca-account-history-')))
    const fromHome = join(fixtureDirectory, 'a')
    const toHome = join(fixtureDirectory, 'b')
    const threadId = '20698035-7f6e-4be6-a355-71782f09b3dd'
    const relative = join(
      'sessions',
      '2026',
      '12',
      '01',
      `rollout-2026-12-01T10-00-00-${threadId}.jsonl`
    )
    const source = join(fromHome, relative)
    const destination = join(toHome, relative)
    const bytes = Buffer.alloc(192 * 1024)
    for (const path of [source, destination]) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, bytes)
    }

    const controller = new AbortController()
    const reason = new Error('stopped during history comparison')
    const abortPath = abortAt === 'source' ? source : destination
    const opened: string[] = []
    const closed: string[] = []
    let openedAfterAbort = false
    let cancelledFileReads = 0
    const recordOpen = (path: string) => {
      opened.push(path)
      openedAfterAbort ||= controller.signal.aborted
    }
    const { open: realOpen } = await vi.importActual<typeof files>('node:fs/promises')
    vi.spyOn(files, 'open').mockImplementation(async (path, flags, mode) => {
      recordOpen(String(path))
      const handle = await realOpen(path, flags, mode)
      const read = handle.read.bind(handle)
      const close = handle.close.bind(handle)
      vi.spyOn(handle, 'read').mockImplementation(async (options) => {
        const result = await read(options)
        if (path === abortPath && ++cancelledFileReads === 1) {
          controller.abort(reason)
        }
        return result
      })
      vi.spyOn(handle, 'close').mockImplementation(async () => {
        await close()
        closed.push(String(path))
      })
      return handle
    })
    const { createReadStream: realCreateReadStream } = await vi.importActual<typeof fs>('node:fs')
    vi.spyOn(fs, 'createReadStream').mockImplementation((path, options) => {
      recordOpen(String(path))
      const stream = realCreateReadStream(path, options)
      if (path === abortPath) {
        stream.once('readable', () => controller.abort(reason))
      }
      stream.once('close', () => {
        closed.push(String(path))
        if (path === abortPath) {
          cancelledFileReads = Math.ceil(stream.bytesRead / (64 * 1024))
        }
      })
      return stream
    })

    const options = { signal: controller.signal }
    if (abortAt === 'before opening') {
      controller.abort(reason)
    }
    const attempt =
      abortAt === 'before opening'
        ? assertMatchingExistingTarget(source, destination, options)
        : assertCodexThreadAccountDestination({ fromHome, toHome, threadId, ...options })
    const result = await attempt.catch((error: unknown) => error)

    const expected =
      abortAt === 'before opening' ? [] : abortAt === 'source' ? [source] : [source, destination]
    expect(opened).toEqual(expected)
    expect(closed).toEqual(expected)
    expect(openedAfterAbort).toBe(false)
    expect(cancelledFileReads).toBe(abortAt === 'before opening' ? 0 : 1)
    expect(result).toBe(reason)
  }
)
