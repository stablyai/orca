import { constants, type Stats } from 'node:fs'
import { link, lstat, mkdir, open, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readNodeFileHandleWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import {
  bestEffortFsyncDirectory,
  stageSecurePosixFile
} from '../../shared/secure-storage/secure-file-async-write'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'

type ReceiptIdentity = Pick<Stats, 'dev' | 'ino'>

export type PublishedWslProviderCloseReceipt = {
  authority: ReceiptIdentity
  auxiliary: ReceiptIdentity
  auxiliaryNeedsSync: boolean
  auxiliaryParentNeedsSync: boolean
}

type ReceiptPublicationRequest = {
  name: string
  body: string
  directory: string
  pendingDirectory: string
}

export const MAX_PROOF_BYTES = 4096

export async function publishWslProviderCloseReceipt(
  { name, body, directory, pendingDirectory }: ReceiptPublicationRequest,
  requireCurrent: () => void
): Promise<PublishedWslProviderCloseReceipt> {
  const root = dirname(directory)
  const createdRoot = await mkdir(root, { recursive: true, mode: 0o700 })
  await validateReceiptDirectory(root)
  await ensureReceiptDirectory(pendingDirectory)
  await ensureReceiptDirectory(directory)
  const pendingPath = join(pendingDirectory, name)
  const receiptPath = join(directory, name)
  const draft = await stageSecurePosixFile(pendingPath, body, true)
  let pendingCreated = false
  let receiptCreated = false
  try {
    requireCurrent()
    pendingCreated = await publishReceipt(draft, pendingPath, body)
    requireCurrent()
    receiptCreated = await publishReceipt(pendingPath, receiptPath, body)
    await unlinkReceipt(draft)
    await Promise.all([
      bestEffortFsyncDirectory(directory),
      bestEffortFsyncDirectory(pendingDirectory),
      bestEffortFsyncDirectory(root),
      createdRoot && bestEffortFsyncDirectory(dirname(createdRoot))
    ])
    const [authority, auxiliary] = await Promise.all([
      readReceiptIdentity(pendingPath, body),
      readReceiptIdentity(receiptPath, body)
    ])
    requireCurrent()
    return {
      authority,
      auxiliary,
      auxiliaryNeedsSync: false,
      auxiliaryParentNeedsSync: false
    }
  } catch (error) {
    await unlinkReceipt(draft)
    if (receiptCreated) {
      await removeDurableReceipt(directory, name, body)
    }
    if (pendingCreated) {
      await removeDurableReceipt(pendingDirectory, name, body)
    }
    throw error
  }
}

export async function reuseWslProviderCloseReceipt(
  { name, body, directory, pendingDirectory }: ReceiptPublicationRequest,
  active: PublishedWslProviderCloseReceipt,
  requireCurrent: () => void
): Promise<void> {
  const pendingPath = join(pendingDirectory, name)
  await validateReceiptDirectory(pendingDirectory)

  const directoryExists = await validateReceiptDirectory(directory).then(
    () => true,
    (error: unknown) => {
      ignoreMissing(error)
      return false
    }
  )
  const receiptPath = join(directory, name)
  const receipt = directoryExists ? await readReceipt(receiptPath) : null
  if (receipt) {
    assertReceiptIdentity(receipt, body, active.auxiliary)
  }
  if (!receipt) {
    await readReceiptIdentity(pendingPath, body, active.authority)
    requireCurrent()
    active.auxiliaryNeedsSync = true
    if (!directoryExists) {
      active.auxiliaryParentNeedsSync = true
      await ensureReceiptDirectory(directory)
    }
    await publishReceipt(pendingPath, receiptPath, body)
    active.auxiliary = active.authority
  }
  const repaired = active.auxiliaryNeedsSync || active.auxiliaryParentNeedsSync
  if (active.auxiliaryNeedsSync) {
    await bestEffortFsyncDirectory(directory)
    active.auxiliaryNeedsSync = false
  }
  if (active.auxiliaryParentNeedsSync) {
    await bestEffortFsyncDirectory(dirname(directory))
    active.auxiliaryParentNeedsSync = false
  }
  if (repaired) {
    await readReceiptIdentity(receiptPath, body, active.auxiliary)
  }
  await readReceiptIdentity(pendingPath, body, active.authority)
  requireCurrent()
}

async function ensureReceiptDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await validateReceiptDirectory(directory)
}

export async function validateReceiptDirectory(directory: string): Promise<void> {
  const stats = await lstat(directory)
  if (!stats.isDirectory() || (stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
    throw new Error('WSL direct provider close directory is not private')
  }
}

export async function readReceipt(path: string) {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  ).catch((error: unknown) => {
    if (!hasErrorCode(error, 'ENOENT')) {
      throw error
    }
    return null
  })
  if (!handle) {
    return null
  }
  try {
    const { buffer, stats } = await readNodeFileHandleWithinLimit(handle, MAX_PROOF_BYTES, {
      regularFileOnly: true
    })
    if ((stats.mode & 0o077) !== 0 || stats.uid !== process.getuid?.()) {
      throw new Error('WSL direct provider close receipt is not private')
    }
    return { buffer, stats }
  } finally {
    await handle.close()
  }
}

function assertReceiptIdentity(
  { buffer, stats }: NonNullable<Awaited<ReturnType<typeof readReceipt>>>,
  body: string,
  identity?: ReceiptIdentity
): ReceiptIdentity {
  const { dev, ino } = stats
  if (
    buffer.toString('utf8') !== body ||
    (identity && (dev !== identity.dev || ino !== identity.ino))
  ) {
    throw new Error('WSL direct provider close publication was replaced')
  }
  return { dev, ino }
}

async function readReceiptIdentity(
  path: string,
  body: string,
  identity?: ReceiptIdentity
): Promise<ReceiptIdentity> {
  const receipt = await readReceipt(path)
  if (!receipt) {
    throw new Error('WSL direct provider close publication was lost')
  }
  return assertReceiptIdentity(receipt, body, identity)
}

async function publishReceipt(source: string, target: string, body: string): Promise<boolean> {
  try {
    // The existing claim belongs to its original close. Both names can share one durable inode.
    await link(source, target)
    return true
  } catch (error) {
    if (
      !hasErrorCode(error, 'EEXIST') ||
      (await readReceipt(target))?.buffer.toString('utf8') !== body
    ) {
      throw error
    }
    return false
  }
}

async function unlinkReceipt(path: string): Promise<void> {
  await unlink(path).catch(ignoreMissing)
}

export async function removeReceipt(
  directory: string,
  name: string,
  expectedBody?: string
): Promise<boolean> {
  try {
    await validateReceiptDirectory(directory)
    const path = join(directory, name)
    if (
      expectedBody !== undefined &&
      (await readReceipt(path))?.buffer.toString('utf8') !== expectedBody
    ) {
      return false
    }
    await unlink(path)
    return true
  } catch (error) {
    ignoreMissing(error)
    return false
  }
}

export async function removeDurableReceipt(
  directory: string,
  name: string,
  expectedBody?: string
): Promise<void> {
  await removeReceipt(directory, name, expectedBody)
  // A previous attempt may have unlinked the name before failing to flush its directory.
  await syncReceiptDirectory(directory)
}

export async function syncReceiptDirectory(directory: string): Promise<void> {
  try {
    await validateReceiptDirectory(directory)
    await bestEffortFsyncDirectory(directory)
  } catch (error) {
    ignoreMissing(error)
  }
}

function ignoreMissing(error: unknown): void {
  if (!hasErrorCode(error, 'ENOENT')) {
    throw error
  }
}
