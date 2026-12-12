import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { PLUGIN_MANIFEST_FILENAME } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_DEV_FOLDER_MISSING_ERROR } from '../../../shared/plugins/plugin-list-entry'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import { withoutByteOrderMark } from '../../../shared/text/byte-order-mark'

// Bound startup/preview metadata reads independently of artifact payload sizes.
export const PLUGIN_MANIFEST_MAX_BYTES = 1024 * 1024

/** Told apart by type: a read error's message carries the path, which may contain any word. */
class PluginManifestTooLargeError extends Error {}

/** The manifest text with any BOM kept, for strict checks that must reject what older Orca cannot read. */
export async function readPluginManifestFileText(rootDir: string): Promise<string> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const stream = createReadStream(join(rootDir, PLUGIN_MANIFEST_FILENAME))
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += bytes.byteLength
    if (totalBytes > PLUGIN_MANIFEST_MAX_BYTES) {
      throw new PluginManifestTooLargeError(
        `${PLUGIN_MANIFEST_FILENAME} exceeds ${PLUGIN_MANIFEST_MAX_BYTES} bytes`
      )
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

export async function readPluginManifestText(rootDir: string): Promise<string> {
  // Why strip here: every caller parses this text as JSON, and an editor's BOM is not a syntax error.
  return withoutByteOrderMark(await readPluginManifestFileText(rootDir))
}

/** Why `readPluginManifestText` failed, worded for the plugin list. */
export async function unreadablePluginManifestError(
  rootDir: string,
  isDev: boolean,
  cause: unknown
): Promise<string> {
  if (cause instanceof PluginManifestTooLargeError) {
    return cause.message
  }
  // Why dev only: installed trees are found by listing them, so their folder exists.
  return isDev && (await isMissingFolder(rootDir))
    ? PLUGIN_DEV_FOLDER_MISSING_ERROR
    : `missing ${PLUGIN_MANIFEST_FILENAME}`
}

/** Only codes that prove absence; a folder we may not read still exists. */
async function isMissingFolder(path: string): Promise<boolean> {
  try {
    await stat(path)
    return false
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    return code === 'ENOENT' || code === 'ENOTDIR'
  }
}
