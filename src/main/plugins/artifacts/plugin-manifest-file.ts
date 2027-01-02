import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { PLUGIN_MANIFEST_FILENAME } from '#shared/plugins/manifest/plugin-manifest'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'

// Bound startup/preview metadata reads independently of artifact payload sizes.
const PLUGIN_MANIFEST_MAX_BYTES = 1024 * 1024

export async function readPluginManifestFileBytes(rootDir: string): Promise<Buffer> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  const stream = createReadStream(join(rootDir, PLUGIN_MANIFEST_FILENAME))
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += bytes.byteLength
    if (totalBytes > PLUGIN_MANIFEST_MAX_BYTES) {
      throw new Error(`${PLUGIN_MANIFEST_FILENAME} exceeds ${PLUGIN_MANIFEST_MAX_BYTES} bytes`)
    }
    chunks.push(bytes)
  }
  return Buffer.concat(chunks, totalBytes)
}

/** The manifest text with any BOM kept, for strict checks that must reject what older Orca cannot read. */
export async function readPluginManifestFileText(
  rootDir: string,
  observeBytes?: (bytes: Buffer) => void
): Promise<string> {
  const bytes = await readPluginManifestFileBytes(rootDir)
  observeBytes?.(bytes)
  return bytes.toString('utf8')
}

export async function readPluginManifestText(
  rootDir: string,
  observeBytes?: (bytes: Buffer) => void
): Promise<string> {
  // Why strip here: every caller parses this text as JSON, and an editor's BOM is not a syntax error.
  return withoutByteOrderMark(await readPluginManifestFileText(rootDir, observeBytes))
}
