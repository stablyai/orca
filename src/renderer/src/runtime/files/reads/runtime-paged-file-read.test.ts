import { describe, expect, it, vi } from 'vitest'
import { readRuntimeFileContent, readRuntimeFilePreview } from './runtime-file-read-client'
import { readFileInChunks } from './runtime-paged-file-read'
import {
  getLocalImageCacheKey,
  loadLocalImageAbsolutePath
} from '@/components/editor/document-images/useLocalImageSrc'
import {
  resetLocalImageCacheState,
  subscribeToLocalImageCacheKey
} from '@/components/editor/document-images/local-image-src-cache'
import { streamDownloadedFile } from './runtime-remote-file-download'
import {
  fsAppendDownloadedFileChunk,
  fsCancelDownloadedFile,
  fsFinishDownloadedFile,
  fsStartDownloadedFile,
  installRuntimeFileClientEnvironment,
  runtimeEnvironmentCall,
  runtimeEnvironmentTransportCall,
  type RuntimeRpcRequest
} from '../runtime-file-client-test-harness'
import { writeRuntimeFile } from '../mutations/runtime-file-mutation-client'
import {
  missingOrIdenticalPrecondition,
  type FileWriteDiskPrecondition
} from '#shared/file-write/file-write-disk-precondition'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import {
  clearRecentRuntimeCompatibilityFailure,
  clearRuntimeCompatibilityCache,
  markRuntimeEnvironmentCompatible,
  observedRuntimeEnvironmentRuntimeId
} from '../../rpc/compatibility/runtime-compatibility-cache'
import { provideFocusedHostEnvironmentId } from '../../rpc/calls/runtime-rpc-background-read'
import { setRelayedWslHostStatusStore } from '../../hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { setRelayedWslHosts } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import { advanceRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'

const shownCancels = vi.hoisted(() => new Map<string, () => void>())
vi.mock('sonner', () => ({
  toast: {
    loading: (_title: string, { id, action }: { id: string; action: { onClick: () => void } }) =>
      shownCancels.set(id, action.onClick),
    dismiss: (id: string) => shownCancels.delete(id)
  }
}))

installRuntimeFileClientEnvironment()

const META = { runtimeId: 'remote-runtime' }
const MB = 1024 * 1024
// Mirrors the host: files.read stops at 512 KiB, a files.readPreview reply at about 3 MB.
const READ_CAP = 512 * 1024
const PREVIEW_CAP = 3_142_000

type ChunkParams = { offset: number; length: number }
type RemoteFile = {
  bytes: Buffer
  /** Stat replies in call order; the last one repeats. */
  stats?: { size: number; mtime: number; ctime?: number }[]
  missingMethods?: string[]
  readChunk?: (params: ChunkParams, bytes: Buffer) => unknown
}

const ok = (result: unknown): unknown => ({ id: 'rpc', ok: true, result, _meta: META })
const fail = (code: string, message: string): unknown => ({
  id: 'rpc',
  ok: false,
  error: { code, message },
  _meta: META
})

function sliceChunk(
  { offset, length }: ChunkParams,
  bytes: Buffer
): { contentBase64: string; bytesRead: number; eof: boolean } {
  const slice = bytes.subarray(offset, offset + length)
  return {
    contentBase64: slice.toString('base64'),
    bytesRead: slice.length,
    eof: offset + slice.length >= bytes.length
  }
}

function isChunkParams(params: unknown): params is ChunkParams {
  return typeof params === 'object' && params !== null && 'offset' in params && 'length' in params
}

/** A paired host with today's single-reply caps and the chunk methods it already has. */
function serveRemoteFile(relativePath: string, file: RemoteFile): void {
  const stats = file.stats ?? [{ size: file.bytes.length, mtime: 1 }]
  const binary = /\.(pdf|png)$/.test(relativePath)
  let statCalls = 0
  runtimeEnvironmentCall.mockImplementation(({ method, params }: RuntimeRpcRequest) => {
    if (file.missingMethods?.includes(method)) {
      return Promise.resolve(fail('method_not_found', `Unknown method: ${method}`))
    }
    if (method === 'files.read') {
      if (binary) {
        return Promise.resolve(fail('runtime_error', 'binary_file'))
      }
      const truncated = file.bytes.length > READ_CAP
      return Promise.resolve(
        ok({
          worktree: 'id:wt-1',
          relativePath,
          content: file.bytes.subarray(0, READ_CAP).toString('utf8'),
          truncated,
          byteLength: Math.min(file.bytes.length, READ_CAP + 1)
        })
      )
    }
    if (method === 'files.readPreview') {
      const cap = binary ? PREVIEW_CAP : READ_CAP
      return Promise.resolve(
        file.bytes.length > cap
          ? fail('runtime_error', 'file_too_large')
          : ok(
              binary
                ? {
                    content: file.bytes.toString('base64'),
                    isBinary: true,
                    isImage: true,
                    mimeType: 'application/pdf'
                  }
                : { content: file.bytes.toString('utf8'), isBinary: false }
            )
      )
    }
    if (method === 'files.stat') {
      const stat = stats[Math.min(statCalls, stats.length - 1)]
      statCalls += 1
      return Promise.resolve(ok({ ...stat, isDirectory: false }))
    }
    if (method === 'files.readChunk' && isChunkParams(params)) {
      return Promise.resolve(ok((file.readChunk ?? sliceChunk)(params, file.bytes)))
    }
    return Promise.reject(new Error(`unexpected method ${method}`))
  })
}

function htmlBytes(length: number): Buffer {
  const unit = '<p class="row">café — résumé 🚀</p>\n'
  const body = unit.repeat(Math.floor(length / Buffer.byteLength(unit)))
  return Buffer.from(body.padEnd(length - Buffer.byteLength(body) + body.length, 'x'))
}

const readChatPicture = (relativePath: string) =>
  readRuntimeFilePreview(
    { ...remote(relativePath), worktreePath: '/remote/repo' },
    `/remote/repo/${relativePath}`,
    { kind: 'chat-image' },
    { preferBinaryBytes: true }
  )

const remote = (relativePath: string) => ({
  target: { kind: 'environment' as const, environmentId: 'env-1' },
  filePath: `/remote/repo/${relativePath}`,
  relativePath,
  worktreeId: 'wt-1'
})

describe('remote reads larger than one RPC reply', () => {
  it.each([
    { change: 'a same-size rewrite', bytes: 'bbbbbb', identity: '1:23' },
    { change: 'a larger replacement', bytes: 'bbbbbbbbb', identity: '1:24' }
  ])('rejects $change between pages at the same mtime', async ({ bytes, identity }) => {
    fsStartDownloadedFile.mockResolvedValue({ canceled: false, transferId: 'save' })
    fsCancelDownloadedFile.mockResolvedValue({ ok: true })

    const download = streamDownloadedFile('report.gz', async (offset) => ({
      ...sliceChunk({ offset, length: 3 }, Buffer.from(offset === 0 ? 'aaaaaa' : bytes)),
      size: offset === 0 ? 6 : bytes.length,
      mtime: 10,
      ctime: offset === 0 ? 10 : 20,
      fileIdentity: offset === 0 ? '1:23' : identity
    }))

    await expect(download).rejects.toThrow(/^$/)
  })

  describe('canceling a download', () => {
    const clickCancel = () => shownCancels.forEach((onClick) => onClick())
    const download = (onRead?: (offset: number) => void) => {
      fsStartDownloadedFile.mockResolvedValue({ canceled: false, transferId: 'save' })
      fsCancelDownloadedFile.mockResolvedValue({ ok: true })
      return streamDownloadedFile('big.bin', async (offset) => {
        onRead?.(offset)
        return sliceChunk({ offset, length: 3 }, Buffer.from('aaabbb'))
      })
    }

    it('discards the partial file when canceled between chunks', async () => {
      const result = await download((offset) => offset > 0 && clickCancel())

      expect(result).toEqual({ canceled: true })
      expect(fsAppendDownloadedFileChunk).toHaveBeenCalledTimes(1)
      expect(fsCancelDownloadedFile).toHaveBeenCalledWith({ transferId: 'save' })
    })

    it('does not save the file when canceled during the last write', async () => {
      fsAppendDownloadedFileChunk
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(async () => clickCancel())

      expect(await download()).toEqual({ canceled: true })
      expect(fsFinishDownloadedFile).not.toHaveBeenCalled()
      expect(fsCancelDownloadedFile).toHaveBeenCalledWith({ transferId: 'save' })
    })

    it('withdraws Cancel before the commit, so a late click cannot hide a failed save', async () => {
      let lateClick = () => {}
      fsAppendDownloadedFileChunk.mockImplementation(async () => {
        lateClick = [...shownCancels.values()][0]
      })
      fsFinishDownloadedFile.mockImplementationOnce(async () => {
        expect(shownCancels.size).toBe(0)
        lateClick()
        throw new Error('disk full')
      })

      await expect(download()).rejects.toThrow('disk full')
    })
  })

  it('opens a paged HTML file as complete editable text', async () => {
    const bytes = htmlBytes(2 * MB)
    serveRemoteFile('report.html', { bytes })

    const result = await readRuntimeFileContent(remote('report.html'))

    // Byte equality also proves no multi-byte character was split at a chunk edge.
    expect(result.isBinary).toBe(false)
    expect(Buffer.from(result.content, 'utf8').equals(bytes)).toBe(true)
  })

  it('rejects a different middle page even when the original file is back by the final stat', async () => {
    const read = readFileInChunks(
      {
        stat: async () => ({ size: 9, mtime: 10, isDirectory: false }),
        readChunk: async (offset, length) => ({
          ...sliceChunk({ offset, length }, Buffer.from(offset === 3 ? 'bbbbbbbbb' : 'aaaaaaaaa')),
          size: 9,
          mtime: offset === 3 ? 20 : 10
        })
      },
      { chunkBytes: 3 }
    )

    await expect(read).rejects.toThrow('File changed on disk')
  })

  it.each([
    { change: 'rewritten', next: { mtime: 20, fileIdentity: '1:1' } },
    {
      change: 'replaced by another file of the same times',
      next: { mtime: 10, fileIdentity: '1:2' }
    }
  ])(
    'does not join two versions of a chat picture $change before its last piece',
    async ({ next }) => {
      const before = Buffer.alloc(4 * MB, 1)
      const after = Buffer.alloc(4 * MB, 2)
      const stats = [{ size: 4 * MB, mtime: 10, fileIdentity: '1:1' }]
      serveRemoteFile('plot.png', {
        bytes: after,
        stats,
        readChunk: (params) => {
          if (params.offset + params.length >= 4 * MB) {
            stats[0] = { size: 4 * MB, ...next }
          }
          const [stamp] = stats
          const page = sliceChunk(
            params,
            stamp.mtime + stamp.fileIdentity === '101:1' ? before : after
          )
          return { ...page, ...stamp }
        }
      })

      const picture = await readChatPicture('plot.png')

      expect(Buffer.compare(picture.binaryBytes ?? Buffer.alloc(0), after)).toBe(0)
    }
  )

  it('starts small again after a chat picture timed out', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1 }])
    const lengths: number[] = []
    const bytes = Buffer.alloc(2 * MB, 1)
    serveRemoteFile('quick.png', {
      bytes,
      readChunk: (params) => {
        lengths.push(params.length)
        return { ...sliceChunk(params, bytes), size: bytes.length, mtime: 1 }
      }
    })
    await readChatPicture('quick.png')
    await readChatPicture('quick.png')
    expect(lengths.slice(0, 2)).toEqual([64 * 1024, 512 * 1024])

    const answer = runtimeEnvironmentCall.getMockImplementation()
    runtimeEnvironmentCall.mockResolvedValueOnce(fail('runtime_timeout', 'Timed out'))
    await expect(readChatPicture('quick.png')).rejects.toThrow('Timed out')
    expect(runtimeEnvironmentCall.getMockImplementation()).toBe(answer)
    lengths.length = 0
    await readChatPicture('quick.png')
    expect(lengths[0]).toBe(64 * 1024)
  })

  it('stops a chat picture nobody shows between pieces, unless someone else waits for it', async () => {
    const context = { target: remote('').target, worktreeId: 'wt-1', worktreePath: '/remote/repo' }
    const read = (forTile: boolean) =>
      loadLocalImageAbsolutePath(
        '/remote/repo/far.png',
        undefined,
        context,
        { kind: 'chat-image' },
        null,
        forTile
      )
    const show = () =>
      subscribeToLocalImageCacheKey(
        getLocalImageCacheKey('/remote/repo/far.png', undefined, context, { kind: 'chat-image' }),
        () => {}
      )
    let hide = show()
    const offsets: number[] = []
    const bytes = Buffer.alloc(100_000, 1)
    serveRemoteFile('far.png', {
      bytes,
      readChunk: (params) => {
        offsets.push(params.offset)
        hide()
        return { ...sliceChunk(params, bytes), size: bytes.length, mtime: 1 }
      }
    })

    expect(await read(true)).toBeNull()
    expect(offsets).toEqual([0])

    hide = show()
    const tile = read(true)
    expect(await read(false)).toMatch(/^blob:/)
    expect(await tile).toMatch(/^blob:/)

    // Whenever an export asks while the tile's read is being given up, it gets the picture.
    const depths = Array.from({ length: 60 }, (_, depth) => depth)
    const exported: (string | null)[] = []
    for (const depth of depths) {
      resetLocalImageCacheState()
      const answered = Promise.withResolvers<void>()
      hide = show()
      const leave = hide
      hide = () => {
        leave()
        answered.resolve()
      }
      void read(true)
      await answered.promise
      for (let turn = 0; turn < depth; turn += 1) {
        await Promise.resolve()
      }
      exported.push(await read(false))
    }
    expect(exported.filter((url) => !url?.startsWith('blob:'))).toEqual([])

    // An older host refuses pieces, then the size: whenever everyone leaves, nothing more is asked.
    const askedForNobody: string[] = []
    for (const lastReply of ['files.readChunk', 'files.readPreview']) {
      for (const depth of depths) {
        resetLocalImageCacheState()
        const answered = Promise.withResolvers<void>()
        const leave = show()
        let shown = true
        runtimeEnvironmentCall.mockImplementation(({ method }: RuntimeRpcRequest) => {
          if (!shown) {
            askedForNobody.push(method)
          }
          if (method === lastReply) {
            answered.resolve()
          }
          return Promise.resolve(
            method === 'files.readPreview'
              ? fail('runtime_error', 'file_too_large')
              : fail('method_not_found', `Unknown method: ${method}`)
          )
        })
        const picture = read(true)
        await answered.promise
        for (let turn = 0; turn < depth; turn += 1) {
          await Promise.resolve()
        }
        leave()
        shown = false
        expect(await picture).toBeNull()
      }
    }
    expect(askedForNobody).toEqual([])

    // One that arrives after everyone left is not put together, even when a single piece is all of it.
    resetLocalImageCacheState()
    hide = show()
    serveRemoteFile('far.png', {
      bytes: bytes.subarray(0, 1_000),
      readChunk: (params) => {
        hide()
        return { ...sliceChunk(params, bytes.subarray(0, 1_000)), size: 1_000, mtime: 1 }
      }
    })
    expect(await read(true)).toBeNull()
  })

  it('rejects a chunk whose payload does not match its byte count', async () => {
    serveRemoteFile('report.html', {
      bytes: htmlBytes(2 * MB),
      readChunk: () => ({ contentBase64: 'YWJj', bytesRead: 9, eof: false })
    })

    await expect(readRuntimeFileContent(remote('report.html'))).rejects.toThrow(
      'Remote file read returned an invalid chunk'
    )
  })
})

type SaveParams = { relativePath?: string; contentBase64?: string }

function isSaveParams(params: unknown): params is SaveParams {
  return (
    typeof params === 'object' &&
    params !== null &&
    ('relativePath' in params || 'contentBase64' in params)
  )
}

describe('remote saves larger than one RPC request', () => {
  // A landed save shown as failed makes the next save a false "changed on disk" conflict. A save
  // shown as landed that the host never wrote would lose the text.
  it('keeps a staged save whose commit reply was lost only when the host holds the text', async () => {
    const text = 'a line of saved text\n'.repeat(45_000)
    const lost = fail('remote_runtime_unavailable', 'Remote Orca runtime closed the connection.')
    /** The host takes begin and chunks; at the commit it may write the file, then answers `reply`. */
    const save = (host: {
      disk: string | Buffer
      writes: boolean
      reply: unknown
      chunk?: unknown
      content?: string
      precondition?: FileWriteDiskPrecondition
      recover?: boolean
    }) => {
      const staged: Buffer[] = []
      serveRemoteFile('big.txt', { bytes: Buffer.from(host.disk) })
      runtimeEnvironmentTransportCall.mockImplementation((request: RuntimeRpcRequest) => {
        const params = isSaveParams(request.params) ? request.params : {}
        if (request.method === 'status.get') {
          return Promise.resolve(createCompatibleRuntimeStatusResponse())
        }
        if (request.method === 'files.saveBegin') {
          return Promise.resolve(ok({ saveId: 'save-1' }))
        }
        if (request.method === 'files.saveChunk') {
          staged.push(Buffer.from(params.contentBase64 ?? '', 'base64'))
          return Promise.resolve(host.chunk ?? ok({}))
        }
        if (request.method === 'files.saveCommit') {
          if (host.writes) {
            serveRemoteFile('big.txt', { bytes: Buffer.concat(staged) })
          }
          return Promise.resolve(host.reply)
        }
        return params.relativePath === 'big.txt'
          ? runtimeEnvironmentCall(request)
          : Promise.resolve(fail('runtime_error', 'ENOENT'))
      })
      return writeRuntimeFile(
        { target: remote('big.txt').target, worktreeId: 'wt-1', worktreePath: '/remote/repo' },
        '/remote/repo/big.txt',
        host.content ?? text,
        undefined,
        host.precondition,
        undefined,
        // Undo passes no options, so its step leaves them out to pin the default.
        host.recover === false ? undefined : { recoverLostReply: true }
      )
    }

    await expect(save({ disk: 'old', writes: true, reply: lost })).resolves.toEqual({ ok: true })
    // Same length as the sent text, so only a content compare tells them apart.
    const other = text.replace('saved', 'other')
    await expect(save({ disk: other, writes: false, reply: lost })).rejects.toThrow(
      'closed the connection'
    )
    await expect(
      save({ disk: 'old', writes: true, reply: fail('runtime_error', 'EIO') })
    ).rejects.toThrow('EIO')
    await expect(save({ disk: text, writes: false, reply: lost, chunk: lost })).rejects.toThrow(
      'closed the connection'
    )
    // The Explorer's Undo restores an entry: matching text from another writer must not count as
    // its restore, or Redo would delete that writer's file.
    await expect(
      save({
        disk: text,
        writes: false,
        reply: lost,
        recover: false,
        precondition: missingOrIdenticalPrecondition(text)
      })
    ).rejects.toThrow('closed the connection')
    // A malformed byte decodes to U+FFFD and would match a sent U+FFFD; bytes are not proven.
    await expect(
      save({
        disk: Buffer.concat([Buffer.from(text), Buffer.from([0xff])]),
        writes: false,
        reply: lost,
        content: `${text}\uFFFD`
      })
    ).rejects.toThrow('closed the connection')
  })

  it('never writes under a stale kept status and lands once after a fresh probe', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
    markRuntimeEnvironmentCompatible(
      'env-1',
      createCompatibleRuntimeStatusResponse('runtime-1').result
    )
    const host: {
      runtimeId: string
      publishedRuntimeId: string
      pairingRevision: number
      capabilities?: ReturnType<
        typeof createCompatibleRuntimeStatusResponse
      >['result']['capabilities']
    } = { runtimeId: 'runtime-2', publishedRuntimeId: 'runtime-1', pairingRevision: 1 }
    let statusCalls = 0
    const refusedPins: string[] = []
    const delivered: string[] = []
    runtimeEnvironmentTransportCall.mockImplementation((request: RuntimeRpcRequest) => {
      if (
        request.expectedEnvironmentPairingRevision !== undefined &&
        request.expectedEnvironmentPairingRevision !== host.pairingRevision
      ) {
        return Promise.resolve(
          fail('runtime_environment_changed', 'Runtime environment pairing changed')
        )
      }
      if (request.method === 'status.get') {
        statusCalls += 1
        const response = createCompatibleRuntimeStatusResponse(host.runtimeId)
        const result = host.capabilities
          ? { ...response.result, capabilities: host.capabilities }
          : response.result
        // Main publishes a new runtime to the window before answering status.get.
        if (host.publishedRuntimeId !== host.runtimeId) {
          clearRecentRuntimeCompatibilityFailure('env-1', result)
          advanceRuntimeEnvironmentConnectionGeneration('env-1')
          host.publishedRuntimeId = host.runtimeId
        }
        return Promise.resolve({ ...response, result })
      }
      if (
        request.expectedEnvironmentRuntimeId !== undefined &&
        request.expectedEnvironmentRuntimeId !== host.runtimeId
      ) {
        refusedPins.push(`${request.method}@${request.expectedEnvironmentRuntimeId}`)
        return Promise.resolve(
          fail('runtime_environment_changed', 'Runtime environment identity changed')
        )
      }
      delivered.push(`${request.method}@${host.runtimeId}`)
      if (request.method === 'files.saveBegin') {
        return Promise.resolve(ok({ saveId: 'save-1' }))
      }
      if (request.method === 'files.saveChunk') {
        return Promise.resolve(ok({}))
      }
      return Promise.resolve(ok({ ok: true }))
    })

    const ctx = {
      target: remote('note.txt').target,
      worktreeId: 'wt-1',
      worktreePath: '/remote/repo'
    }
    const precondition: FileWriteDiskPrecondition = {
      expectedSignature: getDiskBaselineSignature('before')
    }

    // Stale kept runtime-1: refused before sending, status.get publishes runtime-2 before answering, writes once.
    await expect(
      writeRuntimeFile(ctx, '/remote/repo/note.txt', 'after', undefined, precondition)
    ).resolves.toEqual({ ok: true })
    expect(refusedPins).toEqual(['files.writeIfUnchanged@runtime-1'])
    expect(statusCalls).toBe(1)
    expect(delivered).toEqual(['files.writeIfUnchanged@runtime-2'])

    // Second save on runtime-2 reuses the kept status: zero status.get calls.
    await expect(
      writeRuntimeFile(ctx, '/remote/repo/note.txt', 'after-2', undefined, precondition)
    ).resolves.toEqual({ ok: true })
    expect(statusCalls).toBe(1)
    expect(delivered).toEqual([
      'files.writeIfUnchanged@runtime-2',
      'files.writeIfUnchanged@runtime-2'
    ])

    // Large staged save after another restart: status.get publishes runtime-3 before answering, lands once.
    host.runtimeId = 'runtime-3'
    const big = 'line of large text\n'.repeat(45_000)
    await expect(
      writeRuntimeFile(ctx, '/remote/repo/big.txt', big, undefined, precondition)
    ).resolves.toEqual({ ok: true })
    expect(refusedPins).toEqual(['files.writeIfUnchanged@runtime-1', 'files.saveBegin@runtime-2'])
    expect(statusCalls).toBe(2)
    expect(delivered.filter((entry) => entry.startsWith('files.saveBegin@'))).toEqual([
      'files.saveBegin@runtime-3'
    ])
    expect(delivered.filter((entry) => entry.startsWith('files.saveCommit@'))).toEqual([
      'files.saveCommit@runtime-3'
    ])

    // Kept status without staged saves on an upgraded host that now has them: re-probes once and saves.
    const allCaps = createCompatibleRuntimeStatusResponse('runtime-3').result.capabilities ?? []
    const withoutStaged = allCaps.filter((cap) => cap !== 'files.write.staged.v1')
    markRuntimeEnvironmentCompatible('env-1', {
      ...createCompatibleRuntimeStatusResponse('runtime-3').result,
      capabilities: withoutStaged
    })
    await expect(
      writeRuntimeFile(ctx, '/remote/repo/big.txt', big, undefined, precondition)
    ).resolves.toEqual({ ok: true })
    expect(statusCalls).toBe(3)
    expect(delivered.filter((entry) => entry.startsWith('files.saveCommit@'))).toEqual([
      'files.saveCommit@runtime-3',
      'files.saveCommit@runtime-3'
    ])

    // Fresh "no": host genuinely lacks staged saves -> probes once and still refuses without looping.
    host.capabilities = withoutStaged
    markRuntimeEnvironmentCompatible('env-1', {
      ...createCompatibleRuntimeStatusResponse('runtime-3').result,
      capabilities: withoutStaged
    })
    await expect(
      writeRuntimeFile(ctx, '/remote/repo/big.txt', big, undefined, precondition)
    ).rejects.toThrow('too large to save')
    expect(statusCalls).toBe(4)
    host.capabilities = undefined

    // Re-pair refusal drops the kept status and never retries.
    host.pairingRevision = 2
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 2 }])
    markRuntimeEnvironmentCompatible(
      'env-1',
      createCompatibleRuntimeStatusResponse('runtime-3').result
    )
    host.pairingRevision = 3
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 3 }])
    await expect(
      writeRuntimeFile(
        ctx,
        '/remote/repo/note.txt',
        'after-repair',
        undefined,
        precondition,
        () => {
          // Simulate pairing moving just before send (captured at 3, host already at 4).
          host.pairingRevision = 4
          replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 4 }])
        }
      )
    ).rejects.toThrow('pairing changed')
    expect(observedRuntimeEnvironmentRuntimeId('env-1')).toBeUndefined()
    expect(statusCalls).toBe(4)

    // Gesture captured before await still relists a woken relayed idle host without setting personAsked.
    const relayedId = 'relayed-wsl:machine-1:Ubuntu'
    const listRelayedWslHosts = vi.fn().mockResolvedValue([])
    const activation = { isActive: true }
    const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    const writeFlags: { wake?: boolean; personAsked?: boolean }[] = []
    try {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { userActivation: activation }
      })
      Object.assign(window.api.runtimeEnvironments, { listRelayedWslHosts })
      provideFocusedHostEnvironmentId(() => relayedId)
      setRelayedWslHostStatusStore({
        statusIds: () => [],
        answered: () => false,
        publish: () => {},
        clear: () => {},
        machineConnected: () => true
      })
      setRelayedWslHosts(
        [
          {
            environmentId: relayedId,
            pairedEnvironmentId: 'machine-1',
            pairedName: 'Win',
            label: 'Ubuntu',
            distro: 'Ubuntu',
            relay: 'ready',
            idle: true
          }
        ],
        ['machine-1']
      )
      clearRuntimeCompatibilityCache(relayedId)
      runtimeEnvironmentTransportCall.mockImplementation(
        (request: RuntimeRpcRequest & { wake?: boolean; personAsked?: boolean }) => {
          if (request.method === 'status.get') {
            activation.isActive = false
            return Promise.resolve(createCompatibleRuntimeStatusResponse('relayed-r1'))
          }
          writeFlags.push({ wake: request.wake, personAsked: request.personAsked })
          return Promise.resolve(ok({ ok: true }))
        }
      )
      await expect(
        writeRuntimeFile(
          {
            target: { kind: 'environment', environmentId: relayedId },
            worktreeId: 'wt-1',
            worktreePath: '/remote/repo'
          },
          '/remote/repo/note.txt',
          'woke',
          undefined,
          precondition
        )
      ).resolves.toEqual({ ok: true })
      expect(writeFlags).toEqual([{ wake: true, personAsked: undefined }])
      expect(listRelayedWslHosts).toHaveBeenCalledTimes(1)
    } finally {
      setRelayedWslHosts([], [])
      setRelayedWslHostStatusStore(null)
      provideFocusedHostEnvironmentId(() => null)
      if (origNavigator) {
        Object.defineProperty(globalThis, 'navigator', origNavigator)
      } else {
        Reflect.deleteProperty(globalThis, 'navigator')
      }
    }
  })
})
