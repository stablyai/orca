import { link, lstat, open, readFile, rename, unlink } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import {
  temporaryDirectoryEntries,
  type TemporaryScanBudget
} from './native-chat-temporary-scan-budget.ts'

import { syncDirectory } from '../../../shared/file-write/sync-directory.ts'
import { isPnpmStoreVersion } from './native-chat-pnpm-store.ts'
import { isRegenerableEntry } from '../../git/worktrees/removal/regenerable-local-paths.ts'

const PARK_NAME = /^\.orca-removing-[0-9a-f-]{36}$/i
const RECEIPT_SUFFIX = '.receipt.json'
export type TemporaryRetainedPark = { path: string; originalPath: string; reason: string }
type ParkIdentity = { path: string; dev: bigint; ino: bigint }
type ParkRecord = {
  version: 1
  originalName: string
  sessionKey: string
  dev: string
  ino: string
  parentDev: string
  parentIno: string
}

export async function recordTemporaryPark(
  root: string,
  originalPath: string,
  parked: string,
  info: BigIntStats,
  parent: BigIntStats
): Promise<void> {
  const sessionKey = relative(root, originalPath).split(sep)[0]
  const record: ParkRecord = {
    version: 1,
    originalName: basename(originalPath),
    sessionKey,
    dev: String(info.dev),
    ino: String(info.ino),
    parentDev: String(parent.dev),
    parentIno: String(parent.ino)
  }
  const handle = await open(parked + RECEIPT_SUFFIX, 'wx', 0o600)
  try {
    await handle.writeFile(JSON.stringify(record))
    await handle.sync()
  } finally {
    await handle.close()
  }
  await syncDirectory(dirname(parked))
}

export async function finishTemporaryPark(parked: string): Promise<void> {
  await unlink(parked + RECEIPT_SUFFIX).catch(() => {})
  await syncDirectory(dirname(parked))
}

export async function restoreTemporaryPark(
  parked: string,
  originalPath: string,
  expected?: Pick<ParkRecord, 'dev' | 'ino' | 'parentDev' | 'parentIno'>,
  ancestors: ParkIdentity[] = []
): Promise<boolean> {
  try {
    try {
      await lstat(originalPath)
      return false
    } catch (error) {
      if (
        !(
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        )
      ) {
        return false
      }
    }
    for (const ancestor of ancestors) {
      const current = await lstat(ancestor.path, { bigint: true })
      if (
        !current.isDirectory() ||
        current.isSymbolicLink() ||
        current.dev !== ancestor.dev ||
        current.ino !== ancestor.ino
      ) {
        return false
      }
    }
    const info = await lstat(parked, { bigint: true })
    if (expected) {
      const parent = await lstat(dirname(parked), { bigint: true })
      if (
        !parent.isDirectory() ||
        parent.isSymbolicLink() ||
        String(info.dev) !== expected.dev ||
        String(info.ino) !== expected.ino ||
        String(parent.dev) !== expected.parentDev ||
        String(parent.ino) !== expected.parentIno
      ) {
        return false
      }
    }
    if (info.isDirectory()) {
      await rename(parked, originalPath)
    } else {
      await link(parked, originalPath)
      await unlink(parked)
    }
    await finishTemporaryPark(parked)
    return true
  } catch {
    return false
  }
}

async function readParkRecord(path: string): Promise<ParkRecord | null> {
  try {
    const info = await lstat(path)
    if (!info.isFile() || info.size > 4096) {
      return null
    }
    const record: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (
      !record ||
      typeof record !== 'object' ||
      !('version' in record) ||
      record.version !== 1 ||
      !('originalName' in record) ||
      typeof record.originalName !== 'string' ||
      !record.originalName ||
      record.originalName === '.' ||
      record.originalName === '..' ||
      /[\\/]/.test(record.originalName) ||
      !('sessionKey' in record) ||
      typeof record.sessionKey !== 'string' ||
      !/^[0-9a-f]{32}$/.test(record.sessionKey) ||
      !('dev' in record) ||
      typeof record.dev !== 'string' ||
      !/^\d+$/.test(record.dev) ||
      !('ino' in record) ||
      typeof record.ino !== 'string' ||
      !/^\d+$/.test(record.ino) ||
      !('parentDev' in record) ||
      typeof record.parentDev !== 'string' ||
      !/^\d+$/.test(record.parentDev) ||
      !('parentIno' in record) ||
      typeof record.parentIno !== 'string' ||
      !/^\d+$/.test(record.parentIno)
    ) {
      return null
    }
    return {
      version: 1,
      originalName: record.originalName,
      sessionKey: record.sessionKey,
      dev: record.dev,
      ino: record.ino,
      parentDev: record.parentDev,
      parentIno: record.parentIno
    }
  } catch {
    return null
  }
}

async function parkAncestors(root: string, parent: string): Promise<ParkIdentity[]> {
  const part = relative(root, parent)
  if (isAbsolute(part) || part === '..' || part.startsWith(`..${sep}`)) {
    throw new Error('Recovery path is outside temporary storage')
  }
  const ancestors: ParkIdentity[] = []
  let path = root
  for (const segment of ['', ...part.split(sep).filter(Boolean)]) {
    path = join(path, segment)
    const info = await lstat(path, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('Recovery ancestor changed')
    }
    ancestors.push({ path, dev: info.dev, ino: info.ino })
  }
  return ancestors
}

/** Restart restores only the exact recorded inode; deletion always needs a new complete cleanup pass. */
export async function inspectTemporaryParks(
  root: string,
  budget: TemporaryScanBudget,
  owned: (sessionKey: string, candidateFolder?: string) => Promise<boolean>,
  restore = false,
  sessionKeys?: ReadonlySet<string>
): Promise<TemporaryRetainedPark[]> {
  const retained: TemporaryRetainedPark[] = []
  const pending = [root]
  try {
    while (pending.length && retained.length < 200) {
      const parent = pending.pop()!
      const entries = await temporaryDirectoryEntries(parent, budget)
      const names = new Set(entries.map((entry) => entry.name))
      if (isPnpmStoreVersion(parent, names)) {
        continue
      }
      for (const entry of entries) {
        if (retained.length >= 200) {
          budget.incomplete()
          break
        }
        await budget.check()
        const path = join(parent, entry.name)
        if (parent === root && sessionKeys && entry.isDirectory() && !sessionKeys.has(entry.name)) {
          continue
        }
        if (PARK_NAME.test(entry.name)) {
          if (!names.has(entry.name + RECEIPT_SUFFIX)) {
            retained.push({ path, originalPath: '', reason: 'No verified recovery receipt' })
          }
          continue
        }
        if (
          entry.name.endsWith(RECEIPT_SUFFIX) &&
          PARK_NAME.test(entry.name.slice(0, -RECEIPT_SUFFIX.length))
        ) {
          const parked = path.slice(0, -RECEIPT_SUFFIX.length)
          const record = await readParkRecord(path)
          const originalPath = record ? join(parent, record.originalName) : ''
          const relativeParent = relative(root, parent)
          const inSession =
            record &&
            (relativeParent === ''
              ? record.originalName === record.sessionKey
              : relativeParent.split(sep)[0] === record.sessionKey)
          const identity = await lstat(parked, { bigint: true }).catch(() => null)
          if (!identity) {
            if (restore) {
              await finishTemporaryPark(parked)
            }
            continue
          }
          const ancestors = await parkAncestors(root, parent)
          const parentInfo = await lstat(parent, { bigint: true })
          if (
            !record ||
            !inSession ||
            String(identity.dev) !== record.dev ||
            String(identity.ino) !== record.ino ||
            String(parentInfo.dev) !== record.parentDev ||
            String(parentInfo.ino) !== record.parentIno ||
            !(await owned(record.sessionKey, relativeParent === '' ? parked : undefined))
          ) {
            retained.push({
              path: parked,
              originalPath,
              reason: 'Recovery ownership or identity is unverified'
            })
          } else if (
            !restore ||
            !(await restoreTemporaryPark(parked, originalPath, record, ancestors))
          ) {
            retained.push({
              path: parked,
              originalPath,
              reason: restore
                ? 'Original path is occupied or restoration failed'
                : 'Interrupted cleanup can be restored by running cleanup'
            })
          }
          continue
        }
        if (
          entry.isDirectory() &&
          entry.name.toLowerCase() !== '.git' &&
          !isRegenerableEntry(entry.name, true)
        ) {
          if (parent === root && !/^[0-9a-f]{32}$/.test(entry.name)) {
            continue
          }
          if (pending.length >= 10_000) {
            budget.incomplete()
            break
          }
          pending.push(path)
        }
      }
    }
  } catch {
    budget.incomplete()
  }
  if (pending.length) {
    budget.incomplete()
  }
  return retained
}
