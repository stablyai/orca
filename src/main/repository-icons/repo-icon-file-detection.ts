import { open, stat } from 'node:fs/promises'
import { buildImageDataUri } from '../../shared/file-preview/image-data-uri'
import { readRasterImageDimensions } from '../../shared/file-preview/raster-image-dimensions'
import {
  MAX_REPO_ICON_UPLOAD_BYTES,
  sanitizeRepoIcon,
  type RepoIcon
} from '../../shared/repository/appearance/repo-icon'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import type { ExecutionHostFilesystemRoute } from '../providers/execution-host-provider-dispatch'
import { detectImageFileSignature } from '../../shared/file-content/image-file-signature'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'
import { extractIconHref } from './repo-icon-source-href'
import { iconHrefCandidates } from './repo-icon-href-candidates'
import { joinWorktreeRelativePath } from '../runtime/files/paths/runtime-relative-paths'
import { MAX_REPO_ICON_CANDIDATE_BYTES, scanRepoIconCandidates } from './repo-icon-scan'

const REPO_ICON_SOURCE_FILE_CANDIDATES = [
  'index.html',
  'public/index.html',
  'app/routes/__root.tsx',
  'src/routes/__root.tsx',
  'app/root.tsx',
  'src/root.tsx',
  'src/index.html'
]

// Avoid reading large entrypoints just to find a favicon href.
const MAX_REPO_ICON_SOURCE_BYTES = 256 * 1024
const STORED_REPO_ICON_EDGE_PX = 128
// Decode-bomb cap: a 2 MB file can still declare enormous dimensions.
const MAX_REPO_ICON_DECODE_EDGE_PX = 4096

export async function readLocalIconFile(
  repoPath: string,
  relativePath: string,
  limit: number
): Promise<Buffer | null> {
  const filePath = joinWorktreeRelativePath(repoPath, relativePath)
  // Skip large files and devices before opening. A build can still grow the file during the read.
  const info = await stat(filePath)
  if (!info.isFile() || info.size > limit) {
    return null
  }
  const handle = await open(filePath, LOCAL_READ_OPEN_FLAGS)
  try {
    const opened = await handle.stat()
    if (!opened.isFile()) {
      return null
    }
    return await readLocalFileBounded(handle, limit, opened.size)
  } finally {
    await handle.close()
  }
}

function rasterIconDataUri(bytes: Buffer): string | null {
  const encode = getRuntimeDesktopSurface().encodeRepoIconPng
  if (!encode) {
    // Node hosts have no image decoder; only a PNG small enough to store as-is survives.
    return detectImageFileSignature(bytes)?.mimeType === 'image/png' &&
      bytes.byteLength <= MAX_REPO_ICON_UPLOAD_BYTES
      ? buildImageDataUri('image/png', bytes.toString('base64'))
      : null
  }
  const size = readRasterImageDimensions(bytes)
  if (
    !size ||
    size.width > MAX_REPO_ICON_DECODE_EDGE_PX ||
    size.height > MAX_REPO_ICON_DECODE_EDGE_PX
  ) {
    return null
  }
  const png = encode(bytes, STORED_REPO_ICON_EDGE_PX)
  return png && png.byteLength <= MAX_REPO_ICON_UPLOAD_BYTES
    ? buildImageDataUri('image/png', Buffer.from(png).toString('base64'))
    : null
}

async function readLocalRepoIcon(repoPath: string, relativePath: string): Promise<RepoIcon | null> {
  try {
    const svg = /\.svg$/i.test(relativePath)
    const bytes = await readLocalIconFile(
      repoPath,
      relativePath,
      svg ? MAX_REPO_ICON_UPLOAD_BYTES : MAX_REPO_ICON_CANDIDATE_BYTES
    )
    if (!bytes) {
      return null
    }
    const src = svg
      ? `data:image/svg+xml;base64,${bytes.toString('base64')}`
      : rasterIconDataUri(bytes)
    // The hydration validator decides, so a stored icon is never one it would later drop.
    return src
      ? (sanitizeRepoIcon({ type: 'image', src, source: 'file', label: relativePath }) ?? null)
      : null
  } catch {
    return null
  }
}

async function detectLinkedIcon(repoPath: string): Promise<RepoIcon | null> {
  for (const sourceFile of REPO_ICON_SOURCE_FILE_CANDIDATES) {
    try {
      const source = await readLocalIconFile(repoPath, sourceFile, MAX_REPO_ICON_SOURCE_BYTES)
      const href = source ? extractIconHref(source.toString('utf8')) : null
      for (const relativePath of href ? iconHrefCandidates(href, sourceFile) : []) {
        const icon = await readLocalRepoIcon(repoPath, relativePath)
        if (icon) {
          return icon
        }
      }
    } catch {
      // Missing or unreadable source; try the next file.
    }
  }
  return null
}

async function detectLocalImageIcon(repoPath: string): Promise<RepoIcon | null> {
  for (const candidate of await scanRepoIconCandidates(repoPath)) {
    const icon = await readLocalRepoIcon(repoPath, candidate.relativePath)
    if (icon) {
      return icon
    }
  }
  return detectLinkedIcon(repoPath)
}

export function detectRepoFileIcon(
  repoPath: string,
  route: ExecutionHostFilesystemRoute
): Promise<RepoIcon | null> {
  switch (route.kind) {
    case 'local':
      return detectLocalImageIcon(repoPath)
    case 'ssh':
    case 'runtime':
      // Remote paths must never resolve to this machine's files.
      return Promise.resolve(null)
  }
}
