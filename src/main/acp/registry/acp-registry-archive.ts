// Shared archive validation and checksum lookup for Official ACP Registry binary releases.

import { getMainHttpClient } from '../../network/http-client'
import type { AcpRegistryBinaryTarget } from './acp-registry-catalog'

export type AcpRegistryArchiveFormat = 'tar.gz' | 'zip' | 'file'

const UNSUPPORTED_ARCHIVE_SUFFIXES = ['.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.7z', '.rar']

/** `cmd` as a release member path; null for anything that could leave the release folder. */
export function acpRegistryReleaseMember(cmd: string): string | null {
  const segments = cmd.replace(/^\.[\\/]/, '').split(/[\\/]/)
  return segments.every(
    (segment) => segment && !['.', '..'].includes(segment) && !/:/.test(segment)
  )
    ? segments.join('/')
    : null
}

/** Resolves an archive format supported by Orca's managed-runtime extractor. */
export function acpRegistryArchiveFormat(
  url: string,
  options?: { allowRawFile?: boolean }
): AcpRegistryArchiveFormat | null {
  const pathname = new URL(url).pathname.toLowerCase()
  if (pathname.endsWith('.tar.gz') || pathname.endsWith('.tgz')) {
    return 'tar.gz'
  }
  if (pathname.endsWith('.zip')) {
    return 'zip'
  }
  if (UNSUPPORTED_ARCHIVE_SUFFIXES.some((suffix) => pathname.endsWith(suffix))) {
    return null
  }
  return options?.allowRawFile ? 'file' : null
}

/** Some publishers omit inline sha256 in registry.json but publish a `.sha256` sidecar beside the archive. */
export async function acpRegistryArchiveSha256(
  target: Pick<AcpRegistryBinaryTarget, 'archive' | 'sha256'>,
  signal?: AbortSignal
): Promise<string | null> {
  if (target.sha256) {
    return target.sha256
  }
  const response = await getMainHttpClient().fetch(`${target.archive}.sha256`, {
    redirect: 'follow',
    signal
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const listed = (await response.text()).trim().split(/\s+/)[0]?.toLowerCase()
  return listed && /^[a-f0-9]{64}$/.test(listed) ? listed : null
}
