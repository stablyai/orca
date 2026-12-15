import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import type * as NodeZlib from 'node:zlib'
import { create as createTar } from 'tar'
import { describe, expect, it, vi } from 'vitest'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { gcRemoteNodeRuntimeStore } from '../../managed-server/install/remote-node-runtime-store-gc'
import { runtimeStoreInventoryCommand } from '../../managed-server/install/remote-node-runtime-store-inventory'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { streamAndHashDownload } from './orcad-release-stream'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'
import { gcStandaloneOrcadSlots } from './orcad-remote-updater-staging'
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

const fileCalls = vi.hoisted(
  (): { count: number; onReadFile?: (path: string, options?: unknown) => void } => ({ count: 0 })
)
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const counted =
    <A extends unknown[], R>(call: (...args: A) => R, onCall?: (...args: A) => void) =>
    (...args: A): R => {
      fileCalls.count += 1
      onCall?.(...args)
      return call(...args)
    }
  // Every file call the updater and its launch gate can make.
  return {
    ...actual,
    access: counted(actual.access),
    mkdir: counted(actual.mkdir),
    open: counted(actual.open),
    readFile: counted(actual.readFile, (path, options) =>
      fileCalls.onReadFile?.(String(path), options)
    ),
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

  it.skipIf(process.platform === 'win32')(
    'skips host process scans when idle and uses one /proc scan instead of per-process readlink when removing',
    async () => {
      const root = await mkdtemp(join(tmpdir(), 'orcad-gc-perf-'))
      const host = getRemoteHostPlatform('linux-x64')
      const sha = (c: string): string => c.repeat(64)
      const makeRuntime = async (c: string, mtime: number): Promise<void> => {
        const dir = join(root, '.orca-remote', 'runtimes', `node-${sha(c)}`)
        await mkdir(join(dir, 'bin'), { recursive: true })
        await writeFile(join(dir, 'bin', 'node'), '#!/bin/sh\n')
        await chmod(join(dir, 'bin', 'node'), 0o755)
        await writeFile(join(dir, '.verified'), '')
        await utimes(join(dir, '.verified'), mtime, mtime)
      }
      const binDir = join(root, 'shim-bin')
      const logFile = join(root, 'subprocesses.log')
      await mkdir(binDir, { recursive: true })
      for (const tool of ['ps', 'readlink', 'find']) {
        const real = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], {
          encoding: 'utf8'
        }).trim()
        const wrapper = join(binDir, tool)
        await writeFile(wrapper, `#!/bin/sh\necho ${tool} >> "${logFile}"\nexec "${real}" "$@"\n`)
        await chmod(wrapper, 0o755)
      }
      const savedPath = process.env.PATH
      const conn = createLocalOrcadHostTransport()
      process.env.PATH = `${binDir}:${savedPath ?? ''}`
      try {
        // Default inventory command without opt-in keeps process checks enabled.
        expect(runtimeStoreInventoryCommand(host, root)).toContain('need_proc=1')

        // Idle case: only current pin (a) and previous fallback (b) -> zero process scans.
        await makeRuntime('a', 3_000_000)
        await makeRuntime('b', 2_000_000)
        const idle = await gcRemoteNodeRuntimeStore(conn, host, root, { currentPins: [sha('a')] })
        expect(idle).toMatchObject({ state: 'collected', removed: [] })
        const idleCalls = (await readFile(logFile, 'utf8').catch(() => ''))
          .trim()
          .split('\n')
          .filter(Boolean)
        expect(idleCalls.filter((t) => t === 'ps' || t === 'readlink')).toEqual([])

        // Removal case: extra unreferenced runtime (e) -> bounded ps + find, zero per-PID readlinks.
        await writeFile(logFile, '')
        await makeRuntime('e', 1_000_000)
        const collected = await gcRemoteNodeRuntimeStore(conn, host, root, {
          currentPins: [sha('a')]
        })
        expect(collected).toMatchObject({ state: 'collected', removed: [`node-${sha('e')}`] })
        const removeCalls = (await readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean)
        // Initial inventory + 1 per-removal recheck = 2 ps calls, 0 readlink calls on Linux with GNU find.
        expect(removeCalls.filter((t) => t === 'ps').length).toBe(2)
        if (process.platform === 'linux') {
          expect(removeCalls.filter((t) => t === 'readlink').length).toBe(0)
        }
      } finally {
        process.env.PATH = savedPath
        await rm(root, { recursive: true, force: true })
      }
    }
  )

  it('starts no further slot runtime-pin reads after cancellation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orcad-pin-cancel-'))
    const remoteRoot = join(root, '.orca-remote')
    const host = getRemoteHostPlatform('linux-x64')
    const versions = Array.from({ length: 10 }, (_, i) => `0.1.0+${String(i).padStart(12, '0')}`)
    try {
      for (const version of versions) {
        const dir = join(remoteRoot, `orcad-${version}`)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, '.runtime-node'), `${'a'.repeat(64)}\n`)
      }
      await writeFile(
        join(remoteRoot, 'orcad-active.json'),
        JSON.stringify({
          schemaVersion: 1,
          active: versions[0],
          previous: versions[1],
          activatedAt: '2026-12-01T00:00:00.000Z',
          snapshot: null
        })
      )
      const controller = new AbortController()
      let markerReads = 0
      let propagatedSignal: unknown
      fileCalls.onReadFile = (path, options) => {
        if (path.endsWith('.runtime-node')) {
          markerReads += 1
          propagatedSignal =
            typeof options === 'object' && options !== null && 'signal' in options
              ? options.signal
              : undefined
          if (markerReads === 1) {
            controller.abort(new Error('This server is stopping.'))
          }
        }
      }

      await expect(
        gcStandaloneOrcadSlots({
          userDataPath: root,
          host,
          installRoot: join(remoteRoot, `orcad-${versions[0]}`),
          signal: controller.signal,
          listDaemonGenerations: async () =>
            versions.map((version, idx) => ({
              protocolVersion: 100 + idx,
              pid: process.pid,
              entryPath: join(remoteRoot, `orcad-${version}`, 'daemon-entry.js')
            }))
        })
      ).rejects.toThrow(/stopping/)
      expect(markerReads).toBe(1)
      expect(propagatedSignal).toBe(controller.signal)
    } finally {
      fileCalls.onReadFile = undefined
      await rm(root, { recursive: true, force: true })
    }
  })
})
