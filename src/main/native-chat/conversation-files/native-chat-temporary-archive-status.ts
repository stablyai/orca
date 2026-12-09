import { lstat, readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { ownedByOrca, CHAT_FOLDER_NAME, chatTemporaryRoot } from './native-chat-temporary-folder'
import {
  TEMPORARY_CHECKOUT_ARCHIVE_NAME,
  temporaryCheckoutArchiveRoot
} from './native-chat-temporary-archive-git'
import type { TemporaryCheckoutHold } from './native-chat-temporary-checkout-budget'

export async function readTemporaryCheckoutHolds(
  directory: string
): Promise<TemporaryCheckoutHold[]> {
  const root = temporaryCheckoutArchiveRoot(directory)
  const result: TemporaryCheckoutHold[] = []
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory() || !CHAT_FOLDER_NAME.test(entry.name)) {
      continue
    }
    const archive = join(root, entry.name, TEMPORARY_CHECKOUT_ARCHIVE_NAME)
    if (!(await ownedByOrca(archive, entry.name))) {
      continue
    }
    const path = join(archive, 'held.json')
    const info = await lstat(path).catch(() => null)
    if (!info?.isFile() || info.isSymbolicLink() || info.size > 2 * 1024 * 1024) {
      continue
    }
    const rows: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!Array.isArray(rows)) {
      continue
    }
    for (const value of rows) {
      const row: unknown = value
      if (
        !row ||
        typeof row !== 'object' ||
        !('path' in row) ||
        typeof row.path !== 'string' ||
        !('reason' in row) ||
        typeof row.reason !== 'string'
      ) {
        continue
      }
      const registration =
        'kind' in row &&
        row.kind === 'registration' &&
        'administrativePath' in row &&
        typeof row.administrativePath === 'string'
          ? row.administrativePath
          : null
      const part = relative(join(chatTemporaryRoot(directory), entry.name), row.path)
      if (
        !part ||
        isAbsolute(part) ||
        part === '..' ||
        part.startsWith(`..${sep}`) ||
        !(await lstat(registration ?? row.path).catch(() => null))
      ) {
        continue
      }
      result.push({
        path: row.path,
        originalPath: row.path,
        reason: row.reason,
        ...(registration ? { kind: 'registration' as const, administrativePath: registration } : {})
      })
      if (result.length >= 1000) {
        return result
      }
    }
  }
  return result
}
