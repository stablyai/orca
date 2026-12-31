import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'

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

/** Unique sibling backup path for setting aside approved corrupt bytes before recovery. */
export function corruptRegistryBackupPath(registryPath: string): string {
  return join(
    dirname(registryPath),
    `${corruptCopyPrefix(registryPath)}${Date.now()}-${randomBytes(4).toString('hex')}`
  )
}
