import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const downloads = vi.hoisted(() => ({ path: '' }))

vi.mock('electron', () => ({ app: { getPath: () => downloads.path } }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, link: vi.fn(fs.link), open: vi.fn(fs.open) }
})
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: vi.fn(async () => ({}))
}))
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-revision-guard', () => ({
  runtimeEnvironmentRevisionFailure: () => null
}))
vi.mock('../../ipc/runtime-environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => '/registry'
}))
vi.mock('../../ipc/runtime-environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment: vi.fn(async () => ({ ok: true })),
  subscribeRuntimeEnvironment: vi.fn()
}))

import { link, open } from 'node:fs/promises'
import { BROWSER_DOWNLOAD_COPY_FRAME_KIND } from '../../../shared/browser/downloads/browser-download-copy-stream'
import {
  callRuntimeEnvironment,
  subscribeRuntimeEnvironment
} from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { browserDownloadDestinationReservations } from './browser-download-destination'
import {
  cancelBrowserServerDownloadCopy,
  copyBrowserServerDownloadHere
} from './browser-server-download-copy'

const fs = await vi.importActual<typeof FsPromises>('node:fs/promises')
const CONTENT = 'copied'

type Callbacks = Parameters<typeof subscribeRuntimeEnvironment>[5]
type StreamEvent = Parameters<Callbacks['onEvent']>[0]
const response = (result: unknown): StreamEvent => ({
  type: 'response',
  response: { id: 'stream', ok: true, result, _meta: { runtimeId: 'server' } }
})
const frame = (bytes: Buffer): StreamEvent => ({
  type: 'binary',
  bytes: Uint8Array.from([BROWSER_DOWNLOAD_COPY_FRAME_KIND, ...bytes])
})

const acks = vi.fn((_frame: Uint8Array) => true)
const server: { callbacks: Callbacks | null } = { callbacks: null }

/**
 * The server streams `parts` as frames (CONTENT by default), then `end` unless `holdEnd`. Closing
 * the stream from this side makes the transport report it closed, as a real socket does.
 */
function serverSends({
  holdEnd,
  parts = [Buffer.from(CONTENT)]
}: {
  holdEnd: boolean
  parts?: Buffer[]
}) {
  vi.mocked(subscribeRuntimeEnvironment).mockImplementation(async (...args) => {
    const callbacks = args[5]
    server.callbacks = callbacks
    setTimeout(() => {
      const size = parts.reduce((total, part) => total + part.byteLength, 0)
      callbacks.onEvent(response({ type: 'start', size }))
      for (const part of parts) {
        callbacks.onEvent(frame(part))
      }
      if (!holdEnd) {
        callbacks.onEvent(response({ type: 'end' }))
      }
    }, 0)
    return { requestId: 'stream', close: () => callbacks.onClose?.(), sendBinary: acks }
  })
}

const isStaging = (filePath: unknown): boolean => path.basename(String(filePath)).startsWith('.')

/** Wraps the staging file ('staging') or, on a volume without links, the new file in Downloads. */
function wrapWritable(
  which: 'staging' | 'new',
  // Replaces some of the handle's methods; the rest stay the real ones.
  wrap: (handle: FsPromises.FileHandle) => object
): void {
  vi.mocked(open).mockImplementation(async (...args: Parameters<typeof fs.open>) => {
    const handle = await fs.open(...args)
    if (args[1] !== 'wx' || isStaging(args[0]) !== (which === 'staging')) {
      return handle
    }
    return Object.assign(handle, wrap(handle))
  })
}

const withoutHardLinks = (): void => {
  vi.mocked(link).mockRejectedValue(Object.assign(new Error('no links'), { code: 'EPERM' }))
}
const ioError = (message: string, code: string): Error =>
  Object.assign(new Error(message), { code })
const lostWrite = (): Error => ioError('EIO: i/o error, close', 'EIO')

const copy = (copyId: string, rendererGone = new AbortController().signal) =>
  copyBrowserServerDownloadHere(
    { environmentId: 'server', copyId, filename: 'report.pdf' },
    rendererGone
  ).then(
    // What the window receives: IPC carries a structured clone.
    (result) => structuredClone(result)
  )

/** The copy's reservations were released: with nothing on disk under the name, it is offered again. */
async function nameIsFree(): Promise<boolean> {
  await fs.rm(path.join(downloads.path, 'report.pdf'), { force: true })
  const again = await browserDownloadDestinationReservations.reserveIncoming('report.pdf')
  browserDownloadDestinationReservations.release(again.reservationKey)
  return again.filename === 'report.pdf'
}

const releasedOnServer = (): string[] =>
  vi.mocked(callRuntimeEnvironment).mock.calls.map((call) => call[2])

beforeEach(async () => {
  downloads.path = await fs.mkdtemp(path.join(tmpdir(), 'server-download-copy-'))
})

afterEach(async () => {
  vi.mocked(link).mockImplementation(fs.link)
  vi.mocked(open).mockImplementation(fs.open)
  vi.mocked(callRuntimeEnvironment).mockClear()
  acks.mockClear()
  server.callbacks = null
  await fs.rm(downloads.path, { recursive: true, force: true })
})

describe('Save to this computer for a download on a paired server', () => {
  it('Cancel after part of the file arrived stops it and leaves nothing here', async () => {
    serverSends({ holdEnd: true })
    const result = copy('copy-1')
    // A frame is on disk: it was acked.
    await vi.waitFor(() => expect(acks).toHaveBeenCalled())

    expect(cancelBrowserServerDownloadCopy('copy-1')).toBe(true)
    await expect(result).resolves.toEqual({ canceled: true })
    expect(await fs.readdir(downloads.path)).toEqual([])
    expect(releasedOnServer()).toEqual(['browser.releaseDownloadCopy'])
    expect(await nameIsFree()).toBe(true)
  })

  it('a Cancel that comes once the file is being moved into Downloads is refused, and it saves', async () => {
    serverSends({ holdEnd: false })
    withoutHardLinks()
    let admitted: boolean | null = null
    wrapWritable('new', (handle) => {
      const close = handle.close.bind(handle)
      return {
        close: async () => {
          admitted ??= cancelBrowserServerDownloadCopy('copy-13')
          await close()
        }
      }
    })

    const result = await copy('copy-13')

    const destinationPath = path.join(downloads.path, 'report.pdf')
    expect(admitted).toBe(false)
    expect(result).toEqual({ canceled: false, destinationPath })
    expect(await fs.readFile(destinationPath, 'utf8')).toBe(CONTENT)
    expect(await fs.readdir(downloads.path)).toEqual(['report.pdf'])
  })

  it('a failed move into Downloads never removes a file another app saved under its name', async () => {
    serverSends({ holdEnd: false })
    withoutHardLinks()
    const destinationPath = path.join(downloads.path, 'report.pdf')
    wrapWritable('new', (handle) => {
      const close = handle.close.bind(handle)
      return {
        close: async () => {
          await close()
          // Another app saves its own report.pdf (moved in, so a different file), then the close fails.
          const theirs = path.join(downloads.path, 'their-save')
          await fs.writeFile(theirs, 'theirs')
          await fs.rename(theirs, destinationPath)
          throw lostWrite()
        }
      }
    })

    const outcome = await copy('copy-15').then(
      () => null,
      (error: Error) => error
    )

    // Custody first, whatever the error says.
    expect(await fs.readFile(destinationPath, 'utf8')).toBe('theirs')
    expect(await fs.readdir(downloads.path)).toEqual(['report.pdf'])
    expect(outcome?.message).toBe(
      `Saving to ${destinationPath} stopped partway (EIO: i/o error, close). An incomplete file may be left there.`
    )
  })
})
