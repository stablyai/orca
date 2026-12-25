import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { grantDirAclAsync } from '../../../windows/windows-directory-acl'
import { CLAUDE_BOUND_POINTER_REFUSED } from '../claude-profile-paths'

const lastUpdates = new Map<string, Promise<unknown>>()

async function readPointer(pointer: string): Promise<string | null> {
  try {
    return await readFile(pointer, 'utf8')
  } catch (error) {
    // Unreadable is not absent: a caller that refuses existing pointers must still refuse it.
    return isDefinitiveAbsence(error) ? null : ''
  }
}

async function publishPointer(pointer: string, contents: string): Promise<void> {
  const temporary = `${pointer}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, contents, { mode: 0o600 })
    await renameFileWithWindowsRetryAsync(temporary, pointer)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function writePointer(pointer: string, contents: string): Promise<void> {
  const folder = dirname(pointer)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  try {
    await publishPointer(pointer, contents)
  } catch (error) {
    if (process.platform !== 'win32' || !isPermissionError(error)) {
      throw error
    }
    // Chromium can reset inherited userData ACLs after startup; repair the folder and retry once.
    await grantDirAclAsync(folder)
    await publishPointer(pointer, contents)
  }
}

/** Writes what `next` makes of the pointer's contents (null when absent; a null answer leaves it)
 *  and returns what was there. Updates to one pointer run in the order they were asked for, so an
 *  older account folder never lands over a later refusal. */
export async function updateClaudeBoundPointer(
  pointer: string,
  next: (current: string | null) => string | null
): Promise<string | null> {
  const previous = lastUpdates.get(pointer)
  const update = (async () => {
    await previous?.catch(() => undefined)
    const current = await readPointer(pointer)
    const contents = next(current)
    if (contents !== null) {
      await writePointer(pointer, contents)
    }
    return current
  })()
  lastUpdates.set(pointer, update)
  try {
    return await update
  } finally {
    if (lastUpdates.get(pointer) === update) {
      lastUpdates.delete(pointer)
    }
  }
}

/** Makes a pointer open terminals already use refuse `claude`; true when there was one. */
export async function refuseExistingClaudeBoundPointer(pointer: string): Promise<boolean> {
  const previous = await updateClaudeBoundPointer(pointer, (current) =>
    current === null ? null : CLAUDE_BOUND_POINTER_REFUSED
  )
  return previous !== null
}
