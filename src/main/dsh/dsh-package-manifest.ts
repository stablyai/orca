import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '../../shared/validation/plain-record'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'

const MAX_DSH_MANIFEST_BYTES = 256 * 1024

export type PackageManifest = {
  name?: unknown
  version?: unknown
  engines?: Record<string, unknown>
  peerDependencies?: Record<string, unknown>
  dependencies?: Record<string, unknown>
}

export type ManifestRead = PackageManifest | 'absent' | 'unreadable'

export function parseManifest(text: string): ManifestRead {
  if (Buffer.byteLength(text, 'utf8') > MAX_DSH_MANIFEST_BYTES) {
    return 'unreadable'
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isPlainRecord(parsed)) {
      return 'unreadable'
    }
    return {
      name: parsed.name,
      version: parsed.version,
      engines: isPlainRecord(parsed.engines) ? parsed.engines : undefined,
      peerDependencies: isPlainRecord(parsed.peerDependencies)
        ? parsed.peerDependencies
        : undefined,
      dependencies: isPlainRecord(parsed.dependencies) ? parsed.dependencies : undefined
    }
  } catch {
    return 'unreadable'
  }
}

export async function readLocalManifest(filePath: string): Promise<ManifestRead> {
  let opened
  try {
    opened = await openLocalRegularFile(filePath)
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : 'unreadable'
  }
  try {
    if (opened.stats.size > MAX_DSH_MANIFEST_BYTES) {
      return 'unreadable'
    }
    const buffer = await readLocalFileBounded(
      opened.handle,
      MAX_DSH_MANIFEST_BYTES,
      opened.stats.size
    )
    return parseManifest(buffer.toString('utf8'))
  } catch {
    return 'unreadable'
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}
