import type { PathStat } from '../../shared/file-access/path-stat'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeFileReadChunkResult } from '../../shared/file-content/runtime-file-read'

export async function installClientApk(
  source: RuntimeClient,
  worktree: string,
  relativePath: string,
  device: string,
  reinstall: boolean
) {
  if (!source.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--on-client requires a remote build environment.'
    )
  }
  const local = new RuntimeClient(source.userDataPath, undefined, null, null)
  const directory = await mkdtemp(join(tmpdir(), 'orca-emulator-apk-'))
  const path = join(directory, 'app.apk')
  try {
    const file = await open(path, 'wx', 0o600)
    try {
      const length = 512 * 1024
      let offset = 0
      let first: RuntimeFileReadChunkResult | undefined
      for (;;) {
        const { result } = await source.call<RuntimeFileReadChunkResult>('files.readChunk', {
          worktree,
          relativePath,
          offset,
          length
        })
        first ??= result
        const bytes = Buffer.from(result.contentBase64, 'base64')
        if (
          bytes.length !== result.bytesRead ||
          bytes.length > length ||
          (!result.eof && !bytes.length) ||
          result.size !== first.size ||
          result.mtime !== first.mtime ||
          result.ctime !== first.ctime
        ) {
          throw new Error(
            'The APK changed or its transfer was interrupted. Build it again and retry.'
          )
        }
        await file.writeFile(bytes)
        offset += bytes.length
        if (result.eof) {
          if (!offset || (result.size !== undefined && result.size !== offset)) {
            throw new Error('Incomplete APK transfer.')
          }
          const { result: after } = await source.call<PathStat & { ctime?: number }>('files.stat', {
            worktree,
            relativePath
          })
          if (
            after.isDirectory ||
            after.size !== offset ||
            (first.mtime !== undefined && first.mtime !== after.mtime) ||
            (first.ctime !== undefined && first.ctime !== after.ctime)
          ) {
            throw new Error('The APK changed during transfer. Build it again and retry.')
          }
          break
        }
      }
    } finally {
      await file.close()
    }
    return await local.call('emulator.install', { path, device, reinstall })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
