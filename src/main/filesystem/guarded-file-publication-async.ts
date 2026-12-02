import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { getGuardedOperationHeldPath } from './atomic-file-publication'
import { isHardLinkUnsupported } from './hard-link-unsupported-error'
import { assertGuardedFileCurrent } from './concurrent-file-edit-guard'
import { invalidateFileObservation, observeFilePublication } from './file-content-observation'

async function readIfPresent(filePath: string): Promise<Buffer | null> {
  try {
    return await readFile(filePath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

/** Recover an interrupted move by an earlier guarded writer without replacing a later save. */
export async function recoverGuardedFileAsync(target: string, restore = true): Promise<void> {
  const held = getGuardedOperationHeldPath(target)
  const content = await readIfPresent(held)
  if (content === null) {
    return
  }
  const digest = createHash('sha256').update(content).digest('hex').slice(0, 16)
  for (let slot = 0; slot <= 16; slot++) {
    const destination =
      slot === 0 ? target : `${target}.orca-kept-${digest}${slot > 1 ? `-${slot - 1}` : ''}`
    const current = await readIfPresent(destination)
    if (current?.equals(content)) {
      await rm(held, { force: true })
      return
    }
    if (current !== null || (slot === 0 && !restore)) {
      continue
    }
    try {
      if (!(await publishWithoutReplacing(held, destination))) {
        continue
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      throw error
    }
    await rm(held, { force: true })
    if (slot > 0) {
      console.warn('[atomic-file] Kept an earlier version beside', target, destination)
    }
    return
  }
  throw new Error(`Could not keep an earlier version of ${target}`)
}

async function publishWithoutReplacing(source: string, target: string): Promise<boolean> {
  try {
    await link(source, target)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false
    }
    if (!isHardLinkUnsupported(error)) {
      throw error
    }
  }
  // Older filesystems without hard links use the existing check immediately before rename.
  return renameFileWithWindowsRetryAsync(source, target, async () => {
    try {
      await lstat(target)
      return false
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return true
      }
      throw error
    }
  })
}

/** Compare the file that was actually moved aside and publish only into a vacant name. */
export async function writeGuardedFileAsync(
  target: string,
  expectedRaw: string | null,
  text: string,
  mode: number
): Promise<boolean> {
  invalidateFileObservation(target)
  assertGuardedFileCurrent(target)
  await recoverGuardedFileAsync(target)
  await mkdir(dirname(target), { recursive: true })
  const staged = `${target}.${randomUUID()}.tmp`
  const held = getGuardedOperationHeldPath(target)
  let moved = false
  let restore = true
  try {
    await writeFile(staged, text, { mode, flag: 'wx' })
    if (expectedRaw !== null) {
      try {
        moved = await renameFileWithWindowsRetryAsync(target, held, () => {
          assertGuardedFileCurrent(target)
          return true
        })
      } catch (error) {
        if (isDefinitiveAbsence(error)) {
          return false
        }
        throw error
      }
      if (!moved || !(await readIfPresent(held))?.equals(Buffer.from(expectedRaw))) {
        return false
      }
    }
    const published = await publishWithoutReplacing(staged, target)
    if (published) {
      if (moved) {
        await rm(held, { force: true })
      }
      observeFilePublication(target, text)
    } else {
      // A new writer took the name after the move. Keep the earlier bytes beside it.
      restore = false
    }
    return published
  } finally {
    try {
      if (moved) {
        await recoverGuardedFileAsync(target, restore)
      }
    } finally {
      await rm(staged, { force: true }).catch(() => undefined)
    }
  }
}

export async function removeGuardedFileAsync(
  target: string,
  expectedRaw: string
): Promise<boolean> {
  await recoverGuardedFileAsync(target)
  const held = getGuardedOperationHeldPath(target)
  const moved = await renameFileWithWindowsRetryAsync(
    target,
    held,
    async () => (await readIfPresent(target))?.toString('utf8') === expectedRaw
  )
  if (!moved) {
    return false
  }
  try {
    if ((await readIfPresent(held))?.toString('utf8') !== expectedRaw) {
      return false
    }
    await rm(held)
    observeFilePublication(target, null)
    return true
  } finally {
    await recoverGuardedFileAsync(target)
  }
}
