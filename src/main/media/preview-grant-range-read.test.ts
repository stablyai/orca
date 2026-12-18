import { EventEmitter } from 'node:events'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../persistence/loading-store/store'

vi.mock('electron', () => ({ protocol: { handle: vi.fn() } }))
vi.mock('../ipc/filesystem/access/local-file-access-resolution', () => ({
  resolveLocalFileRequestPath: vi.fn(async (filePath: string) => filePath)
}))
vi.mock('../wsl/filesystem/wsl-unc-access-gate', () => ({
  guardWslUncPathAccess: vi.fn((_path: string, access: () => Promise<unknown>) => access())
}))

import { handleMediaPreviewRequest, readLocalFilePreview } from './media-preview-protocol'
import { readPreviewGrantRange } from './preview-grant-range-read'
import { PREVIEW_RANGE_VERSION_CHANGED_MESSAGE } from '../../shared/file-preview/preview-range-read-limit'

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

const emitter = new EventEmitter()
const sender = {
  id: 7101,
  on: vi.fn().mockImplementation((name, callback) => emitter.on(name, callback)),
  removeListener: vi
    .fn()
    .mockImplementation((name, callback) => emitter.removeListener(name, callback))
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked authorization resolver never reads Store members.
const store = {} as Store

describe('readPreviewGrantRange', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-preview-range-'))
  })

  afterEach(async () => {
    emitter.emit('destroyed')
    await rm(directory, { recursive: true, force: true })
  })

  async function mint(name: string, bytes: Buffer | string): Promise<string> {
    const filePath = join(directory, name)
    await writeFile(filePath, bytes)
    const result = await readLocalFilePreview({ sender }, { filePath }, store, { documents: true })
    return result?.mediaUrl ?? ''
  }

  it('serves image and PDF grants only to their owning renderer and rejects non-document grants', async () => {
    const pngUrl = await mint('logo.png', ONE_BY_ONE_PNG)
    const videoUrl = await mint('clip.mp4', Buffer.from([0, 0, 0, 24]))

    const full = await readPreviewGrantRange(sender, {
      url: pngUrl,
      offset: 0,
      length: ONE_BY_ONE_PNG.length + 16
    })
    expect(Buffer.from(full.bytes).equals(ONE_BY_ONE_PNG)).toBe(true)
    expect(
      (
        await readPreviewGrantRange(sender, {
          url: pngUrl,
          offset: ONE_BY_ONE_PNG.length,
          length: 16
        })
      ).bytes.byteLength
    ).toBe(0)

    await expect(
      readPreviewGrantRange(
        { ...sender, id: sender.id + 1 },
        { url: pngUrl, offset: 0, length: 16 }
      )
    ).rejects.toThrow('Preview is no longer available')
    await expect(
      readPreviewGrantRange(sender, { url: videoUrl, offset: 0, length: 4 })
    ).rejects.toThrow('Preview is no longer available')

    emitter.emit('destroyed')
    await expect(
      readPreviewGrantRange(sender, { url: pngUrl, offset: 0, length: 16 })
    ).rejects.toThrow('Preview is no longer available')
  })

  it('pins a save to the version the viewer was served, not a later replacement', async () => {
    const url = await mint('shot.png', ONE_BY_ONE_PNG)
    const served = await handleMediaPreviewRequest(new Request(url))
    expect(served.status).toBe(200)
    await served.arrayBuffer()

    const replacement = join(directory, 'next.png')
    await writeFile(replacement, Buffer.concat([ONE_BY_ONE_PNG, Buffer.from('extra')]))
    await rename(replacement, join(directory, 'shot.png'))

    await expect(
      readPreviewGrantRange(sender, { url, offset: 0, length: 1024, shown: true })
    ).rejects.toThrow(PREVIEW_RANGE_VERSION_CHANGED_MESSAGE)
  })
})
