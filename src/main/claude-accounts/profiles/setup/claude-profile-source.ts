import { randomUUID } from 'node:crypto'
import {
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  rmdir,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '../../../../shared/text/byte-order-mark'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'

/** The folder a profile last shared from; beside settings-sync.json, outside the folder Claude reads. */
function sourceRecordPath(profileHome: string): string {
  return join(dirname(profileHome), 'config-source.json')
}

async function orNullWhenAbsent<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

export async function readClaudeProfileSource(profileHome: string): Promise<string | null> {
  const text = await orNullWhenAbsent(() => readFile(sourceRecordPath(profileHome), 'utf8'))
  try {
    const record = text === null ? null : parseJsonWithoutByteOrderMark(text)
    const dir =
      typeof record === 'object' && record !== null && 'configDir' in record
        ? record.configDir
        : undefined
    return typeof dir === 'string' && dir ? dir : null
  } catch {
    // An unparsable record is rewritten by the next setup.
    return null
  }
}

export async function writeClaudeProfileSource(profileHome: string, source: string): Promise<void> {
  if ((await readClaudeProfileSource(profileHome)) === resolve(source)) {
    return
  }
  const target = sourceRecordPath(profileHome)
  const staged = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, `${JSON.stringify({ configDir: resolve(source) })}\n`, { mode: 0o600 })
    await renameFileWithWindowsRetryAsync(staged, target)
  } finally {
    await rm(staged, { force: true })
  }
}

/** A prepared profile without a record shared from `legacySource`, the default before folders were chosen. */
export async function claudeProfileSourceChanged(
  profileHome: string,
  source: string,
  legacySource: string
): Promise<boolean> {
  return resolve((await readClaudeProfileSource(profileHome)) ?? legacySource) !== resolve(source)
}

async function sameBytes(left: string, right: string | Buffer): Promise<boolean> {
  const [a, b] = await Promise.all([
    orNullWhenAbsent(() => readFile(left)),
    typeof right === 'string' ? orNullWhenAbsent(() => readFile(right)) : right
  ])
  return a !== null && b !== null && a.equals(b)
}

/**
 * Drop what setup shared from `previous` so the next pass shares from `next`: links into it, and
 * copies the next folder lacks. Moves no files; history made through the old links stays there.
 */
export async function releaseClaudeProfileSource(
  profileHome: string,
  previous: string,
  next: string,
  orcaCopies: Partial<Record<string, Buffer>> = {}
): Promise<void> {
  const names = (await orNullWhenAbsent(() => readdir(profileHome))) ?? []
  for (const name of names) {
    // Hidden entries hold this account's own state and login, never a shared copy.
    if (name.startsWith('.')) {
      continue
    }
    const target = join(profileHome, name)
    const entry = await lstatIfPresent(target)
    const old = join(previous, name)
    if (entry?.isSymbolicLink()) {
      const linked = await orNullWhenAbsent(() => realpath(target))
      // Setup links the source path itself, so a link into a deleted old folder still names it.
      const intoOld =
        linked === null
          ? resolve(profileHome, await readlink(target)) === resolve(old)
          : linked === (await orNullWhenAbsent(() => realpath(old)))
      if (intoOld) {
        // A Windows junction is removed as a directory.
        await unlink(target).catch(() => rmdir(target))
      }
      continue
    }
    const copy = orcaCopies[name]
    if (
      entry?.isFile() &&
      name !== 'settings.json' &&
      !(await lstatIfPresent(join(next, name))) &&
      ((await sameBytes(target, old)) || (copy !== undefined && (await sameBytes(target, copy))))
    ) {
      await unlink(target)
    }
  }
}
