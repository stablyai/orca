/** The saved failures' file (wsl-host-setup-failures). */
import { readFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '#shared/validation/plain-record'
import { durableWriteTempPath, writeFileDurable } from '../../../filesystem/durable-file-write'

/** Null when which distros failed is unknown. */
export async function readWslHostSetupFailures(path: string): Promise<Map<string, unknown> | null> {
  try {
    const saved: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!isPlainRecord(saved)) {
      throw new Error('not a record')
    }
    return new Map(Object.entries(saved))
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return new Map()
    }
    console.warn('[wsl-hosts] Could not read which WSL hosts failed to set up:', error)
    return null
  }
}

export async function writeWslHostSetupFailures(
  path: string,
  failed: ReadonlyMap<string, unknown>
): Promise<void> {
  try {
    const text = JSON.stringify(Object.fromEntries(failed))
    await writeFileDurable(durableWriteTempPath(path), path, text, 0o600)
  } catch (error) {
    console.warn('[wsl-hosts] Could not save which WSL hosts failed to set up:', error)
  }
}
