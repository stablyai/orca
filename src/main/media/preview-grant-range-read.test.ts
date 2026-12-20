import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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

import { readLocalFilePreview } from './media-preview-protocol'
import { readPreviewGrantRange } from './preview-grant-range-read'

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

  it('serves image, PDF and audio grants only to their owning renderer and rejects video grants', async () => {
    const pngUrl = await mint('logo.png', ONE_BY_ONE_PNG)
    const videoUrl = await mint('clip.mp4', Buffer.from([0, 0, 0, 24]))

    const full = await readPreviewGrantRange(sender, pngUrl, 0, ONE_BY_ONE_PNG.length + 16)
    expect(Buffer.from(full).equals(ONE_BY_ONE_PNG)).toBe(true)
    expect(
      (await readPreviewGrantRange(sender, pngUrl, ONE_BY_ONE_PNG.length, 16)).byteLength
    ).toBe(0)

    await expect(
      readPreviewGrantRange({ ...sender, id: sender.id + 1 }, pngUrl, 0, 16)
    ).rejects.toThrow('Preview is no longer available')
    const audioUrl = await mint('voice.mp3', Buffer.from([1, 2, 3, 4]))
    expect(Array.from(await readPreviewGrantRange(sender, audioUrl, 1, 2))).toEqual([2, 3])
    await expect(
      readPreviewGrantRange({ ...sender, id: sender.id + 1 }, audioUrl, 0, 4)
    ).rejects.toThrow('Preview is no longer available')
    await expect(readPreviewGrantRange(sender, videoUrl, 0, 4)).rejects.toThrow(
      'Preview is no longer available'
    )

    emitter.emit('destroyed')
    await expect(readPreviewGrantRange(sender, pngUrl, 0, 16)).rejects.toThrow(
      'Preview is no longer available'
    )
  })
})
