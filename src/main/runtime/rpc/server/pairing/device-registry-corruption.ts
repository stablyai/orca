import { copyFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

// Corrupt registries may recover from backup; absence cannot justify a client erasing its key.
function corruptCopyPrefix(registryPath: string): string {
  return `${basename(registryPath)}.corrupt-`
}

export function corruptRegistryCopyExists(registryPath: string): boolean {
  try {
    const prefix = corruptCopyPrefix(registryPath)
    return readdirSync(dirname(registryPath)).some((name) => name.startsWith(prefix))
  } catch {
    return false
  }
}

/** Saves a backup copy without removing the canonical file, so a failed or interrupted
 *  rewrite never leaves `orca-devices.json` missing. True when copied; false when absent. */
export function quarantineCorruptRegistry(registryPath: string): boolean {
  const target = join(dirname(registryPath), `${corruptCopyPrefix(registryPath)}${Date.now()}`)
  try {
    copyFileSync(registryPath, target)
    return true
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw error
    }
    return false
  }
}

export function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
