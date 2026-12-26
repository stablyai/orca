// Copies beside a per-server JSON file from a run that quit without being able to read it: the file
// itself set aside (`.unreadable`), or what that run held (`.unsaved`). Each can be the only one.

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isFileMissing } from '../../../shared/errors/errno-code'
import {
  readTextFileWithWindowsRetryAsync,
  removeFileWithWindowsRetry,
  renameFileWithWindowsRetry
} from '../../../shared/file-write/windows-retry-file-operations'

export type FileCopy = { path: string; raw: string }

export const pathForUnsaved = (filePath: string): string => `${filePath}.${randomUUID()}.unsaved`

export async function readFileCopies(filePath: string): Promise<FileCopy[]> {
  const prefix = `${basename(filePath)}.`
  const names = await readdir(dirname(filePath)).catch((): string[] => [])
  const copies: FileCopy[] = []
  for (const name of names) {
    if (name.startsWith(prefix) && /\.(unreadable|unsaved)$/.test(name)) {
      const path = join(dirname(filePath), name)
      const raw = await readTextFileWithWindowsRetryAsync(path).catch(() => null)
      if (raw !== null) {
        copies.push({ path, raw })
      }
    }
  }
  return copies
}

/** At quit. `isInPlace`: the file could be neither read nor renamed, so no save may replace it. */
export function readOrSetAside(filePath: string): { copy?: FileCopy; isInPlace: boolean } {
  try {
    return { copy: { path: filePath, raw: readFileSync(filePath, 'utf8') }, isInPlace: false }
  } catch (error) {
    if (isFileMissing(error)) {
      return { isInPlace: false }
    }
  }
  const aside = `${filePath}.${randomUUID()}.unreadable`
  try {
    renameFileWithWindowsRetry(filePath, aside)
  } catch (error) {
    return { isInPlace: !isFileMissing(error) }
  }
  try {
    // The rename waited for the other program, which can be done with the file by now.
    return { copy: { path: aside, raw: readFileSync(aside, 'utf8') }, isInPlace: false }
  } catch {
    return { isInPlace: false }
  }
}

/** Returns the ones that are still there. */
export async function removeFileCopies(paths: readonly string[]): Promise<string[]> {
  const kept: string[] = []
  for (const path of paths) {
    await rm(path, { force: true }).catch(() => kept.push(path))
  }
  return kept
}

export function removeFileCopiesNow(paths: readonly string[]): void {
  for (const path of paths) {
    try {
      removeFileWithWindowsRetry(path)
    } catch (error) {
      console.warn('[per-server-json-file] Could not remove a copy that was read:', error)
    }
  }
}
