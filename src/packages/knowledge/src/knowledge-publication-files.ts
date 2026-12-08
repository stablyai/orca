import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { assertWindowsUsableEntryName } from '../../../main/filesystem/windows-entry-name'
import {
  writeFileAtomicallyIfUnchanged,
  recoverInterruptedGuardedFileOperation
} from '../../../main/filesystem/atomic-file-publication'
import { syncDirectory } from '../../../main/filesystem/durable-file-write'
import { readKnowledgeFile } from './knowledge-files'
import { knowledgeDigest } from './knowledge-record-codec'
import type { KnowledgePublication } from '../../../shared/knowledge/knowledge-publication'

export class KnowledgePublicationConflict extends Error {
  constructor(
    readonly path: string,
    readonly displacedBytes: Buffer | null
  ) {
    super(`Knowledge file changed during publication: ${path}`)
    this.name = 'KnowledgePublicationConflict'
  }
}

export async function knowledgePublicationPath(root: string, relative: string): Promise<string> {
  const segments = relative.split('/')
  if (
    /[\\\0:]/.test(relative) ||
    segments.some((segment) => !segment || segment === '.' || segment === '..')
  ) {
    throw new Error('Unsafe Knowledge publication path')
  }
  let parent = resolve(root)
  for (const segment of ['', ...segments.slice(0, -1)]) {
    if (segment) {
      parent = join(parent, segment)
      assertWindowsUsableEntryName(parent)
      try {
        await mkdir(parent, { mode: 0o700 })
        await syncDirectory(dirname(parent))
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw error
        }
      }
    }
    const info = await lstat(parent)
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(parent)) !== parent) {
      throw new Error('Unsafe Knowledge publication directory')
    }
  }
  const path = join(parent, segments.at(-1)!)
  assertWindowsUsableEntryName(path)
  return path
}

async function currentBytes(root: string, path: string): Promise<Buffer | null> {
  try {
    return await readKnowledgeFile(root, path, Number.MAX_SAFE_INTEGER)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function installKnowledgeChange(
  root: string,
  change: KnowledgePublication['changes'][number]
): Promise<void> {
  if (change.blob) {
    throw new Error('Knowledge uploads require the streaming publication installer')
  }
  const path = await knowledgePublicationPath(root, change.path)
  await currentBytes(root, `${change.path}.orca-guarded`)
  recoverInterruptedGuardedFileOperation(path)
  const bytes = Buffer.from(change.bytesBase64, 'base64')
  const before =
    change.beforeBytesBase64 === null ? null : Buffer.from(change.beforeBytesBase64, 'base64')
  const observed = await currentBytes(root, change.path)
  if (observed?.equals(bytes)) {
    const handle = await open(path, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await syncDirectory(dirname(path))
    return
  }
  if ((observed === null ? null : knowledgeDigest(observed)) !== change.beforeHash) {
    throw new KnowledgePublicationConflict(change.path, observed)
  }
  if (!writeFileAtomicallyIfUnchanged(path, before, bytes, { mode: 0o600, durable: true })) {
    throw new KnowledgePublicationConflict(change.path, await currentBytes(root, change.path))
  }
  await syncDirectory(dirname(path))
}
