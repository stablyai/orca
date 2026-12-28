import { access, lstat, open, readdir, readFile, stat, type FileHandle } from 'node:fs/promises'
import { realpath, type Dirent } from 'node:fs'
import { boundedDirectoryNames } from '../bounded-directory-names'
import { openPinnedRegularFile } from './pinned-regular-file'
import {
  invalidTranscriptHandleError,
  type WslTranscriptFsDirent,
  type WslTranscriptFsProcessRequest
} from './wsl-transcript-fs-process-protocol'

function serializeDirent(entry: Dirent): WslTranscriptFsDirent {
  return {
    name: entry.name,
    parentPath: entry.parentPath,
    isBlockDevice: entry.isBlockDevice(),
    isCharacterDevice: entry.isCharacterDevice(),
    isDirectory: entry.isDirectory(),
    isFIFO: entry.isFIFO(),
    isFile: entry.isFile(),
    isSocket: entry.isSocket(),
    isSymbolicLink: entry.isSymbolicLink()
  }
}

export class WslTranscriptFsProcessOperations {
  private readonly handles = new Map<number, FileHandle>()
  private nextHandleId = 1

  async execute(request: WslTranscriptFsProcessRequest): Promise<unknown> {
    switch (request.operation) {
      case 'drive-root':
        return new Promise<string>((resolve, reject) =>
          realpath.native(request.path, (error, path) => (error ? reject(error) : resolve(path)))
        )
      case 'access':
        await access(request.path)
        return true
      case 'stat':
        return stat(request.path)
      case 'lstat':
        return lstat(request.path)
      case 'readdir':
        return (await readdir(request.path, { withFileTypes: true })).map(serializeDirent)
      case 'bounded-directory-names':
        return boundedDirectoryNames(request.path, request.limit)
      case 'readfile':
        return readFile(request.path, request.encoding)
      case 'open': {
        // Checked here, where the handle lives: the client only ever holds its ID.
        const handle = request.regularFile
          ? await openPinnedRegularFile(request.path)
          : await open(request.path, 'r')
        const handleId = this.nextHandleId++
        this.handles.set(handleId, handle)
        return handleId
      }
      case 'read': {
        const handle = this.handles.get(request.handleId)
        if (!handle) {
          throw invalidTranscriptHandleError()
        }
        if (request.length <= 0) {
          return Buffer.alloc(0)
        }
        const buffer = Buffer.allocUnsafe(request.length)
        const { bytesRead } = await handle.read(buffer, 0, request.length, request.position)
        if (bytesRead === 0) {
          return Buffer.alloc(0)
        }
        if (
          bytesRead === request.length &&
          buffer.byteOffset === 0 &&
          buffer.buffer.byteLength === bytesRead
        ) {
          return buffer
        }
        // Copy short reads into an exact-sized backing buffer so advanced IPC never sends the full 1 MiB slab.
        const exact = Buffer.allocUnsafeSlow(bytesRead)
        buffer.copy(exact, 0, 0, bytesRead)
        return exact
      }
      case 'close': {
        const handle = this.handles.get(request.handleId)
        this.handles.delete(request.handleId)
        await handle?.close()
        return true
      }
    }
  }
}
