import { mkdtemp, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readLocalFileRange } from '../../../../src/main/filesystem/local-file-io/local-file-range-read'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import { openMobileFileMediaRangeSource } from './mobile-file-media-range-source'
import { createCachedRangeReader } from './mobile-media-range-cache'

it('rejects a replacement before mixing cached and new bytes from stamped ranges', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-media-replacement-'))
  try {
    const filePath = join(directory, 'preview.mp4')
    const nextPath = join(directory, 'replacement.mp4')
    const original = Buffer.alloc(1024 * 1024, 1)
    const replacement = Buffer.alloc(original.length, 2)
    await writeFile(filePath, original)
    await writeFile(nextPath, replacement)
    await utimes(filePath, 1_700_000_000, 1_700_000_000)
    await utimes(nextPath, 1_700_000_100, 1_700_000_100)
    const client: MobileFilePreviewRpcSender = {
      async sendRequest(method, params) {
        if (method === 'files.stat') {
          const file = await stat(filePath)
          return {
            ok: true,
            id: 'fixture',
            result: {
              size: file.size,
              mtime: file.mtimeMs,
              ctime: file.ctimeMs,
              isDirectory: false
            },
            _meta: { runtimeId: 'fixture' }
          }
        }
        if (
          method !== 'files.readChunk' ||
          typeof params !== 'object' ||
          params === null ||
          !('offset' in params) ||
          !('length' in params) ||
          typeof params.offset !== 'number' ||
          typeof params.length !== 'number'
        ) {
          throw new Error('Unexpected range request')
        }
        return {
          ok: true,
          id: 'fixture',
          result: await readLocalFileRange(filePath, params.offset, params.length),
          _meta: { runtimeId: 'fixture' }
        }
      }
    }
    const signal = new AbortController().signal
    const target = { worktreeId: 'fixture', relativePath: 'preview.mp4' }
    const source = await openMobileFileMediaRangeSource(client, target, signal)
    const { readRange } = createCachedRangeReader(source.readChunk, source.size, source.chunkSize)
    const boundary = source.chunkSize - 1
    expect(await readRange(boundary, 1, signal)).toEqual(Uint8Array.of(1))

    await rename(nextPath, filePath)

    await expect(readRange(boundary, 2, signal)).rejects.toThrow('File changed during download')
    const fresh = await openMobileFileMediaRangeSource(client, target, signal)
    const freshReader = createCachedRangeReader(fresh.readChunk, fresh.size, fresh.chunkSize)
    expect(await freshReader.readRange(boundary, 2, signal)).toEqual(Uint8Array.of(2, 2))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
