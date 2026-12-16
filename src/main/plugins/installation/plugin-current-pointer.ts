import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  writePluginFileAtomically,
  type PluginAtomicWriteOptions
} from './plugin-atomic-file-write'

export const PLUGIN_CURRENT_POINTER_FILENAME = 'current'
export const PLUGIN_CURRENT_POINTER_MAX_BYTES = 128

const PLUGIN_ROLLED_BACK_FROM_FILENAME = '.rolled-back-from'

export function readPluginCurrentPointer(pluginDir: string): Promise<string | null> {
  return readPluginHashFile(pluginDir, PLUGIN_CURRENT_POINTER_FILENAME)
}

/** The content hash the last rollback left. */
export function readPluginRolledBackFrom(pluginDir: string): Promise<string | null> {
  return readPluginHashFile(pluginDir, PLUGIN_ROLLED_BACK_FROM_FILENAME)
}

export async function writePluginRolledBackFrom(
  pluginDir: string,
  contentHash: string
): Promise<void> {
  await writePluginFileAtomically(join(pluginDir, PLUGIN_ROLLED_BACK_FROM_FILENAME), contentHash)
}

/** Cap hash-file reads so corrupt/sparse files cannot allocate unbounded startup memory. */
async function readPluginHashFile(pluginDir: string, filename: string): Promise<string | null> {
  const target = join(pluginDir, filename)
  const chunks: Buffer[] = []
  let totalBytes = 0
  try {
    for await (const chunk of createReadStream(target)) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += bytes.byteLength
      if (totalBytes > PLUGIN_CURRENT_POINTER_MAX_BYTES) {
        throw new Error(`plugin ${filename} file exceeds its size limit`)
      }
      chunks.push(bytes)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8').trim()
}

export async function writePluginCurrentPointer(
  pluginDir: string,
  contentHash: string,
  options?: Pick<PluginAtomicWriteOptions, 'afterWrite' | 'beforeRename'>
): Promise<void> {
  await writePluginFileAtomically(
    join(pluginDir, PLUGIN_CURRENT_POINTER_FILENAME),
    contentHash,
    options
  )
}

export async function restorePluginCurrentPointer(
  pluginDir: string,
  previousContentHash: string | null
): Promise<void> {
  if (previousContentHash === null) {
    await rm(join(pluginDir, PLUGIN_CURRENT_POINTER_FILENAME), { force: true })
    return
  }
  await writePluginCurrentPointer(pluginDir, previousContentHash)
}
