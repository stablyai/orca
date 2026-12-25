import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as NodeZlib from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'

const compressedReads: number[] = []
const gunzipInputs: number[] = []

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
