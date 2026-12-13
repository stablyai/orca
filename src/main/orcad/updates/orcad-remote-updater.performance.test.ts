import { randomBytes } from 'node:crypto'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type * as NodeZlib from 'node:zlib'
import { create as createTar } from 'tar'
import { describe, expect, it, vi } from 'vitest'
import { streamAndHashDownload } from './orcad-release-stream'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'
import { extractVerifiedOrcadTar } from './orcad-release-tar'

const compressedReads: number[] = []
const gunzipInputs: number[] = []
let stopArchiveRead: ((path: string, stream: NodeFs.ReadStream) => void) | undefined

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    createReadStream(
      path: NodeFs.PathLike,
      options?: Parameters<typeof NodeFs.createReadStream>[1]
    ) {
      const stream = actual.createReadStream(path, options)
      if (String(path).endsWith('.tar.gz')) {
        stream.once('close', () => compressedReads.push(stream.bytesRead))
      }
      stopArchiveRead?.(String(path), stream)
      return stream
    }
  }
})

const fileCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const counted =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      fileCalls.count += 1
      return call(...args)
    }
  // Every file call the updater and its launch gate can make.
  return {
    ...actual,
    access: counted(actual.access),
    mkdir: counted(actual.mkdir),
    open: counted(actual.open),
    readFile: counted(actual.readFile),
    readdir: counted(actual.readdir),
    realpath: counted(actual.realpath),
    rename: counted(actual.rename),
    rm: counted(actual.rm),
    stat: counted(actual.stat),
    writeFile: counted(actual.writeFile)
  }
})

vi.mock('node:zlib', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeZlib>()
  return {
    ...actual,
    createGunzip(options?: NodeZlib.ZlibOptions) {
      const stream = actual.createGunzip(options)
      stream.once('end', () => gunzipInputs.push(stream.bytesWritten))
      return stream
    }
  }
})

describe('orcad remote updater performance contracts', () => {
  it('reads and decompresses the verified gzip bytes once while extracting a real tar member', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orcad-archive-perf-'))
    try {
      const archive = join(root, 'release.tar.gz')
      const extractDir = join(root, 'extracted')
      await mkdir(extractDir)
      await writeFile(join(root, 'VERSION'), 'package bytes')
      await createTar({ cwd: root, file: archive, gzip: true }, ['VERSION'])
      const { byteLength } = await readFile(archive)
      await extractVerifiedOrcadTar(archive, join(root, 'release.tar'), extractDir)
      expect(await readFile(join(extractDir, 'VERSION'), 'utf8')).toBe('package bytes')
      expect(compressedReads).toEqual([byteLength])
      expect(gunzipInputs).toEqual([byteLength])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(['release.tar.gz', 'release.tar'])(
    'stops reading %s at cancellation and waits for the reader to close',
    async (filename) => {
      const root = await mkdtemp(join(tmpdir(), 'orcad-archive-stop-'))
      try {
        const archive = join(root, 'release.tar.gz')
        const tar = join(root, 'release.tar')
        const extractDir = join(root, 'extracted')
        await mkdir(extractDir)
        // Use an incompressible member so gzip input spans multiple reads too.
        const payloadBytes = 1024 * 1024
        await writeFile(join(root, 'payload'), randomBytes(payloadBytes))
        await createTar({ cwd: root, file: archive, gzip: true }, ['payload'])

        const host = new AbortController()
        const pathToStop = join(root, filename)
        const totalBytes = filename === 'release.tar.gz' ? (await stat(archive)).size : payloadBytes
        let interrupted: NodeFs.ReadStream | undefined
        stopArchiveRead = (path, stream) => {
          if (path === pathToStop) {
            interrupted = stream
            stream.on('data', () => {
              if (stream.bytesRead >= 128 * 1024) {
                host.abort()
              }
            })
          }
        }

        await expect(
          extractVerifiedOrcadTar(archive, tar, extractDir, host.signal)
        ).rejects.toThrow(/abort/i)
        expect(interrupted?.closed).toBe(true)
        expect(interrupted?.bytesRead).toBeLessThan(totalBytes)
      } finally {
        stopArchiveRead = undefined
        await rm(root, { recursive: true, force: true })
      }
    }
  )

  it.each([
    [10, 'c7c31ed6686bb62c7981c0ffc16759f7e60fb95231c847964d2674a4d269fe72'],
    [100, 'a093eff2b36284227d4395a9118aefaca30a3d6e0d0dc6b86fec72ad3b77acdf']
  ])('bounds listener count across %i backpressure drains', async (chunks, expectedDigest) => {
    let maxErrorListeners = 0
    let maxDrainListeners = 0
    const backpressured = new Writable({
      highWaterMark: 1,
      write(_chunk, _encoding, callback) {
        queueMicrotask(() => {
          maxErrorListeners = Math.max(maxErrorListeners, backpressured.listenerCount('error'))
          maxDrainListeners = Math.max(maxDrainListeners, backpressured.listenerCount('drain'))
          callback()
        })
      }
    })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < chunks; i += 1) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]))
        }
        controller.close()
      }
    })
    const digest = await streamAndHashDownload(new Response(body), 'unused', {
      fileStream: backpressured
    })
    expect(digest).toBe(expectedDigest)
    expect(maxErrorListeners).toBeLessThanOrEqual(2)
    expect(maxDrainListeners).toBe(1)
    expect(backpressured.listenerCount('error')).toBe(0)
    expect(backpressured.listenerCount('drain')).toBe(0)
  })

  // Guards the #53574 perf finding: status is polled by every paired client and must stay in memory.
  it('answers a thousand status polls without one file call or request', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orcad-status-poll-'))
    const requests = vi.fn()
    vi.stubGlobal('fetch', requests)
    try {
      const updater = await createOrcadRemoteUpdaterController({
        arch: 'x64',
        userDataPath: root,
        installRoot: join(root, 'orcad'),
        getShutdownTrigger: () => null
      })
      fileCalls.count = 0

      for (let poll = 0; poll < 1_000; poll += 1) {
        updater.getSnapshot('runtime')
      }

      expect(fileCalls.count).toBe(0)
      expect(requests.mock.calls).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      await rm(root, { recursive: true, force: true })
    }
  })
})
