// Shared archive validation and checksum lookup for Official ACP Registry binary releases.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { fetchGitHubPublicApiJson } from '../../github/api/github-release-fetch'
import { getMainHttpClient } from '../../network/http-client'
import type { AcpRegistryBinaryTarget } from './acp-registry-catalog'

type AcpRegistryArchiveFormat = 'tar.gz' | 'zip' | 'file'

const UNSUPPORTED_ARCHIVE_SUFFIXES = ['.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.7z', '.rar']

const githubReleaseAssetsSchema = lazyZodSchema(() =>
  z.object({
    assets: z.array(z.object({ browser_download_url: z.string(), digest: z.string().nullish() }))
  })
)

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

/** GitHub's own digest of a github.com release download; null for other URLs and assets without one. */
async function githubReleaseArchiveSha256(
  archive: string,
  signal?: AbortSignal
): Promise<string | null> {
  const [, owner, repo, tag] =
    archive.match(
      /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/releases\/download\/([^?#]+)\/[^/?#]+$/
    ) ?? []
  if (!tag) {
    return null
  }
  const release = githubReleaseAssetsSchema.parse(
    await fetchGitHubPublicApiJson(
      `https://api.github.com/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(decodeURIComponent(tag))}`,
      { signal, errorLabel: `${owner}/${repo}` }
    )
  )
  const digest = release.assets.find((asset) => asset.browser_download_url === archive)?.digest
  return digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1] ?? null
}

/** Without an inline sha256, the publisher's `.sha256` sidecar decides; without either, GitHub's digest. */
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
    return response.status === 404 ? githubReleaseArchiveSha256(target.archive, signal) : null
  }
  const listed = (await response.text()).trim().split(/\s+/)[0]?.toLowerCase()
  return listed && /^[a-f0-9]{64}$/.test(listed) ? listed : null
}
