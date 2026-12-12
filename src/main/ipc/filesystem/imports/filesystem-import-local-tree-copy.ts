import { constants, type Stats } from 'node:fs'
import { mkdir, type FileHandle } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  lstat,
  lstatBigInt,
  open,
  readdirWithFileTypes,
  rm,
  unlink
} from '../../../filesystem/asar-transparent-fs'
import { assertWindowsUsableEntryName } from '../../../filesystem/windows-entry-name'
import { settleAllOrThrowFirst } from '../../../../shared/concurrency/map-with-concurrency'
import { assertNotCopyIntoSelf } from '../../../../shared/copy-path'

const COPY_BATCH_SIZE = 4

export async function preScanForSymlinks(dirPath: string): Promise<boolean> {
  const entries = await readdirWithFileTypes(dirPath)
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      return true
    }
    if (entry.isDirectory()) {
      const childPath = join(dirPath, entry.name)
      if (await preScanForSymlinks(childPath)) {
        return true
      }
    }
  }
  return false
}

export async function recursiveCopyDir(srcDir: string, destDir: string): Promise<void> {
  assertWindowsUsableEntryName(destDir)
  // The walk reads the destination as it grows, so a copy into the source never ends.
  await assertNotCopyIntoSelf(srcDir, await lstatBigInt(srcDir), destDir)
  // A failed exclusive mkdir gives us no ownership to roll back.
  await mkdir(destDir, { recursive: false })
  try {
    await copyDirectoryContents(srcDir, destDir)
  } catch (error) {
    await rm(destDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function copyDirectoryContents(srcDir: string, destDir: string): Promise<void> {
  const entries = await readdirWithFileTypes(srcDir)
  // Finish every batch before descending or rolling back so nested folders share one limit.
  const files: string[] = []
  async function flushFiles(): Promise<void> {
    await settleAllOrThrowFirst(
      files.map((name) => copyLocalFileNoFollow(join(srcDir, name), join(destDir, name)))
    )
    files.length = 0
  }
  for (const entry of entries) {
    if (entry.isFile()) {
      files.push(entry.name)
      if (files.length === COPY_BATCH_SIZE) {
        await flushFiles()
      }
      continue
    }
    if (files.length > 0) {
      await flushFiles()
    }
    const srcPath = join(srcDir, entry.name)
    const dstPath = join(destDir, entry.name)
    const statResult = await lstat(srcPath)
    if (statResult.isSymbolicLink()) {
      throw new Error(`Symlink not allowed in '${entry.name}'`)
    }
    if (statResult.isDirectory()) {
      assertWindowsUsableEntryName(dstPath)
      await mkdir(dstPath, { recursive: false })
      await copyDirectoryContents(srcPath, dstPath)
      continue
    }
    if (!statResult.isFile()) {
      throw new Error(`Unsupported file type in '${entry.name}'`)
    }
    await copyLocalFileNoFollow(srcPath, dstPath, statResult)
  }
  if (files.length > 0) {
    await flushFiles()
  }
}

export async function copyLocalFileNoFollow(
  srcPath: string,
  dstPath: string,
  statResult?: Stats
): Promise<void> {
  assertWindowsUsableEntryName(dstPath)
  const beforeOpenStat = statResult ?? (await lstat(srcPath))
  if (beforeOpenStat.isSymbolicLink()) {
    throw new Error(`Symlink not allowed in '${basename(srcPath)}'`)
  }
  if (!beforeOpenStat.isFile()) {
    throw new Error(`Unsupported file type in '${basename(srcPath)}'`)
  }

  let destinationCreated = false
  const sourceHandle = await open(srcPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  let destinationHandle: FileHandle | null = null
  try {
    const openedStat = await sourceHandle.stat()
    if (
      !openedStat.isFile() ||
      (typeof beforeOpenStat.size === 'number' && openedStat.size !== beforeOpenStat.size) ||
      (typeof beforeOpenStat.ino === 'number' &&
        beforeOpenStat.ino !== 0 &&
        openedStat.ino !== 0 &&
        openedStat.ino !== beforeOpenStat.ino) ||
      (typeof beforeOpenStat.dev === 'number' &&
        beforeOpenStat.dev !== 0 &&
        openedStat.dev !== 0 &&
        openedStat.dev !== beforeOpenStat.dev)
    ) {
      throw new Error(`File changed during import: '${basename(srcPath)}'`)
    }
    // Copy from the authorized O_NOFOLLOW handle so a swapped source cannot redirect through a symlink.
    // Keep the source's execute bits, but stay owner-writable like files the user creates in Orca.
    destinationHandle = await open(dstPath, 'wx', (openedStat.mode | 0o200) & 0o777)
    destinationCreated = true
    await pipeline(sourceHandle.createReadStream(), destinationHandle.createWriteStream())
  } catch (error) {
    if (destinationCreated) {
      await unlink(dstPath).catch(() => {})
    }
    throw error
  } finally {
    await sourceHandle.close().catch(() => {})
    await destinationHandle?.close().catch(() => {})
  }
}
