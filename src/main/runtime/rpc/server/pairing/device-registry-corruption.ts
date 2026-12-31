import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { writeSecureFile } from '#shared/secure-storage/secure-file'

// Corrupt registries may recover from backup; absence cannot justify a client erasing its key.
function corruptCopyPrefix(registryPath: string): string {
  return `${basename(registryPath)}.corrupt-`
}

export function corruptRegistryCopyExists(registryPath: string): boolean {
  try {
    const prefix = corruptCopyPrefix(registryPath)
    return readdirSync(dirname(registryPath)).some((name) => name.startsWith(prefix))
  } catch (error) {
    return !isFileMissing(error)
  }
}

export async function corruptRegistryCopyExistsAsync(registryPath: string): Promise<boolean> {
  try {
    const prefix = corruptCopyPrefix(registryPath)
    const names = await readdir(dirname(registryPath))
    return names.some((name) => name.startsWith(prefix))
  } catch (error) {
    // Only ENOENT proves no quarantine copy exists; permission/I/O failures stay doubtful.
    return !isFileMissing(error)
  }
}

/** Atomically backs up exact approved corrupt bytes with confirmed owner-only permissions; throws otherwise. */
export function quarantineCorruptRegistry(
  registryPath: string,
  approvedBytes: Buffer | null
): void {
  if (!approvedBytes) {
    throw new Error(`Cannot back up corrupt registry ${registryPath}: missing approved bytes`)
  }
  const target = join(
    dirname(registryPath),
    `${corruptCopyPrefix(registryPath)}${Date.now()}-${randomBytes(4).toString('hex')}`
  )
  const restricted = writeSecureFile(target, approvedBytes, {
    durable: 'compatible',
    ownerOnly: true
  })
  if (!restricted) {
    throw new Error(
      `Cannot back up corrupt registry ${registryPath}: owner-only permissions could not be confirmed`
    )
  }
}
