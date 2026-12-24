import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  filesFromBrowserDrop,
  holdBrowserAttachmentFiles,
  holdBrowserFolder
} from '@/lib/files/drop/browser-attachment-files'
import { decodeBase64Bytes } from '@/lib/base64-bytes'
import { FILE_BYTES_WRITE_CHUNK_BYTES } from '../../../../../shared/file-write/file-bytes-write'
import {
  stageBrowserFilesForRuntimeUpload,
  uploadBrowserFileToRuntime
} from './web-browser-file-upload'

type ChunkParams = { relativePath: string; contentBase64: string; append: boolean }

const mocks = vi.hoisted(() => ({
  callEnvironmentEnvelope:
    vi.fn<(selector: string, method: string, params: ChunkParams) => Promise<unknown>>()
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  callEnvironmentEnvelope: mocks.callEnvironmentEnvelope
}))

async function stageAndUpload(file: File): Promise<Uint8Array> {
  const [token] = holdBrowserAttachmentFiles([file])
  const { sources } = await stageBrowserFilesForRuntimeUpload({ sourcePaths: [token!] })
  const source = sources[0]!
  if (source.status !== 'staged' || source.entries[0]?.kind !== 'file') {
    throw new Error('expected a staged file')
  }
  const { relativePath: _, kind: __, ...expected } = source.entries[0]
  await uploadBrowserFileToRuntime({
    environmentId: 'env-1',
    sourceRootPath: token!,
    entryRelativePath: '',
    expected,
    worktree: 'id:wt-1',
    relativePath: 'dir/.upload.tmp'
  })
  let written: Uint8Array<ArrayBuffer>[] = []
  for (const [, , chunk] of mocks.callEnvironmentEnvelope.mock.calls) {
    expect(chunk.relativePath).toBe('dir/.upload.tmp')
    if (!chunk.append) {
      written = []
    }
    written.push(decodeBase64Bytes(chunk.contentBase64))
  }
  return new Uint8Array(await new Blob(written).arrayBuffer())
}

describe('web browser file upload', () => {
  beforeEach(() => {
    mocks.callEnvironmentEnvelope.mockReset()
    mocks.callEnvironmentEnvelope.mockResolvedValue({ ok: true, result: {} })
  })

  it('writes every byte of a multi-chunk file to the host temp path', async () => {
    const bytes = Uint8Array.from(
      { length: FILE_BYTES_WRITE_CHUNK_BYTES * 2 + 17 },
      (_, index) => (index * 31) % 256
    )

    const written = await stageAndUpload(new File([bytes], 'data.bin', { lastModified: 1 }))

    expect(mocks.callEnvironmentEnvelope).toHaveBeenCalledTimes(3)
    expect(written).toEqual(bytes)
  })

  it('still creates the temp file for an empty file', async () => {
    const written = await stageAndUpload(new File([], 'empty.txt', { lastModified: 1 }))

    expect(mocks.callEnvironmentEnvelope).toHaveBeenCalledTimes(1)
    expect(written).toEqual(new Uint8Array())
  })

  it('refuses a file whose size no longer matches what was staged', async () => {
    const [token] = holdBrowserAttachmentFiles([new File(['abc'], 'a.txt', { lastModified: 1 })])

    await expect(
      uploadBrowserFileToRuntime({
        environmentId: 'env-1',
        sourceRootPath: token!,
        entryRelativePath: '',
        expected: { byteLength: 2, inode: 0, deviceId: 0, modifiedAtMs: 1 },
        worktree: 'id:wt-1',
        relativePath: '.a.txt.tmp'
      })
    ).rejects.toThrow('File changed since it was staged')
    expect(mocks.callEnvironmentEnvelope).not.toHaveBeenCalled()
  })

  it('skips paths that are not held browser files', async () => {
    const { sources } = await stageBrowserFilesForRuntimeUpload({
      sourcePaths: ['/home/user/secret.txt']
    })

    expect(sources).toEqual([
      { sourcePath: '/home/user/secret.txt', status: 'skipped', reason: 'unsupported' }
    ])
  })

  it('skips a dropped folder and a name the host would split on its backslash', async () => {
    const folder = new File([], 'photos')
    const regular = new File([], 'empty.txt')
    const drop = {
      items: [
        { kind: 'file', getAsFile: () => folder, webkitGetAsEntry: () => ({ isDirectory: true }) },
        { kind: 'file', getAsFile: () => regular, webkitGetAsEntry: () => ({ isDirectory: false }) }
      ]
    } as unknown as DataTransfer
    const [folderToken, regularToken] = holdBrowserAttachmentFiles(filesFromBrowserDrop(drop))
    const [backslashToken] = holdBrowserAttachmentFiles([new File(['x'], 'a\\b.txt')])

    const { sources } = await stageBrowserFilesForRuntimeUpload({
      sourcePaths: [folderToken, regularToken, backslashToken]
    })

    expect(sources.map((source) => source.status)).toEqual(['skipped', 'staged', 'skipped'])
  })

  it('refuses a file over the per-file remote import limit before any byte is sent', async () => {
    const huge = new File(['x'], 'disk.img')
    Object.defineProperty(huge, 'size', { value: 3 * 1024 * 1024 * 1024 })
    const [token] = holdBrowserAttachmentFiles([huge])

    const { sources } = await stageBrowserFilesForRuntimeUpload({ sourcePaths: [token!] })

    expect(sources[0]).toMatchObject({ status: 'failed' })
    expect(mocks.callEnvironmentEnvelope).not.toHaveBeenCalled()
  })

  it('stages a held folder as a tree and streams a nested file by its entry path', async () => {
    const nested = new File(['nested bytes'], 'a.csv', { lastModified: 7 })
    const token = holdBrowserFolder({
      name: 'project',
      entries: [
        { relativePath: 'data', kind: 'directory' },
        { relativePath: 'data/a.csv', kind: 'file', file: nested }
      ],
      files: new Map([['data/a.csv', nested]])
    })

    const { sources } = await stageBrowserFilesForRuntimeUpload({ sourcePaths: [token] })
    const source = sources[0]!
    if (source.status !== 'staged') {
      throw new Error('expected a staged folder')
    }
    expect(source.kind).toBe('directory')
    expect(source.entries.map((entry) => `${entry.kind}:${entry.relativePath}`)).toEqual([
      'directory:',
      'directory:data',
      'file:data/a.csv'
    ])

    const fileEntry = source.entries[2]
    if (fileEntry?.kind !== 'file') {
      throw new Error('expected a staged file entry')
    }
    const { relativePath: _, kind: __, ...expected } = fileEntry
    await uploadBrowserFileToRuntime({
      environmentId: 'env-1',
      sourceRootPath: token,
      entryRelativePath: 'data/a.csv',
      expected,
      worktree: 'id:wt-1',
      relativePath: 'project/data/.upload.tmp'
    })
    const sent = mocks.callEnvironmentEnvelope.mock.calls.map(([, , chunk]) => chunk)
    expect(sent).toHaveLength(1)
    expect(new TextDecoder().decode(decodeBase64Bytes(sent[0]!.contentBase64))).toBe('nested bytes')
  })

  it('fails a folder whose walk recorded an error', async () => {
    const token = holdBrowserFolder({
      name: 'deep',
      entries: [],
      files: new Map(),
      error: 'too deep'
    })

    const { sources } = await stageBrowserFilesForRuntimeUpload({ sourcePaths: [token] })

    expect(sources[0]).toEqual({ sourcePath: token, status: 'failed', reason: 'too deep' })
  })
})
