import { createHash } from 'node:crypto'
import { link, readFile, rm } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { getGuardedOperationHeldPath } from './atomic-file-publication'
import { isHardLinkUnsupported } from './hard-link-unsupported-error'
import { observeFilePublication } from './file-content-observation'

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
export async function recoverGuardedFileAsync(target: string): Promise<void> {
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
    if (current !== null) {
      continue
    }
    try {
      await link(held, destination)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
        continue
      }
      if (!isHardLinkUnsupported(error)) {
        throw error
      }
      if (
        !(await renameFileWithWindowsRetryAsync(
          held,
          destination,
          async () => (await readIfPresent(destination)) === null
        ))
      ) {
        continue
      }
    }
    await rm(held, { force: true })
    if (slot > 0) {
      console.warn('[atomic-file] Kept an earlier version beside', target, destination)
    }
    return
  }
  throw new Error(`Could not keep an earlier version of ${target}`)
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
