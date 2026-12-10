// Read an image a visual names, on the chat's host: the chat-image path rule, a bounded no-follow read, and the bytes' own type.

import { createHash } from 'node:crypto'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type {
  AgentSessionReadVisualImageResult,
  AgentSessionVisualImageReadError
} from '../../../shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import {
  isLocalNativeChatVisualImagePath,
  NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES,
  stripNativeChatVisualImageQuery
} from '../../../shared/native-chat/visuals/native-chat-visual-images'
import { detectBrowserImageMimeType } from '../../../shared/file-content/image-file-signature'
import { resolveLocalFileRequestPath } from '../../ipc/filesystem/access/local-file-access-resolution'
import {
  isDescendantOrEqualExact,
  isENOENT
} from '../../filesystem/local-file-io/filesystem-path-containment'
import { readLocalFilePrefix } from '../../filesystem/local-file-io/local-regular-file-read'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import { NATIVE_CHAT_VISUAL_OPEN_FLAGS } from './native-chat-visual-file-read'

const SNIFF_BYTES = 4096

class ImageRefusal extends Error {
  constructor(readonly refusal: AgentSessionVisualImageReadError) {
    super(refusal)
  }
}

function isMissing(error: unknown): boolean {
  return isENOENT(error) || (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')
}

/** The path one spelling of the page's text names; null for another platform's absolute form. */
function pathFor(folder: string, src: string): string | null {
  if (/^file:/i.test(src)) {
    try {
      return fileURLToPath(src)
    } catch {
      return null
    }
  }
  if (src.length === 0) {
    return null
  }
  if (/^[A-Za-z]:[\\/]/.test(src)) {
    // Inside a script string a Windows path's backslashes arrive escaped.
    return process.platform === 'win32' ? src.replaceAll('\\\\', '\\') : null
  }
  if (src.startsWith('/')) {
    return process.platform === 'win32' ? null : src
  }
  return join(folder, src)
}

/** Literal-first spellings for an image attribute value (`&amp;`, percent-decoded, then query/fragment stripped). */
export function nativeChatVisualImageSpellings(src: string): string[] {
  const bare = stripNativeChatVisualImageQuery(src)
  const out: string[] = []
  for (const item of bare && bare !== src ? [src, bare] : [src]) {
    out.push(item, item.replaceAll('&amp;', '&'))
    try {
      out.push(decodeURIComponent(item))
    } catch {
      // Not percent-encoded.
    }
  }
  return [...new Set(out)].filter(
    (value) => !value.includes('\0') && isLocalNativeChatVisualImagePath(value)
  )
}

/** Paths the page's text may mean, most literal first: literal, `&amp;`, percent-decoded, then query/fragment stripped. */
function candidatePaths(folder: string, src: string): string[] {
  const paths = nativeChatVisualImageSpellings(src).map((spelling) => pathFor(folder, spelling))
  return [...new Set(paths)].filter((path): path is string => path !== null && !path.includes('\0'))
}

/** The chat's own folder needs no authorization; anything else follows the rule chat Markdown images do (no devices, no network shares outside projects). */
async function authorizedPath(
  path: string,
  folder: string,
  store: RuntimeStore,
  scratchOnly: boolean
): Promise<string> {
  // A folder swapped for a link could lead anywhere, a network share included.
  if (isDescendantOrEqualExact(resolve(path), resolve(folder))) {
    // Let missing scratch folders surface ENOENT as not_found rather than a scratchOnly denial.
    const owned = await Promise.all([lstat(folder), lstat(dirname(folder))])
    if (!owned.some((stats) => stats.isSymbolicLink())) {
      const real = await realpath(path)
      if (isDescendantOrEqualExact(real, await realpath(folder))) {
        return real
      }
    }
  }
  if (scratchOnly) {
    throw new ImageRefusal('denied')
  }
  return resolveLocalFileRequestPath(path, { kind: 'chat-image' }, store)
}

async function readWindow(handle: FileHandle, offset: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled)
    if (bytesRead === 0) {
      break
    }
    filled += bytesRead
  }
  return buffer.subarray(0, filled)
}

type ImageReadArgs = {
  folder: string
  src: string
  store: RuntimeStore
  knownRevision?: string
  offset?: number
  maxBytes?: number
  /** Only files in the chat's own folder. */
  scratchOnly?: boolean
  /** Bounds one reply for remote callers (a multiple of 3, so pages join as base64); undefined sends the rest. */
  windowBytes?: number
}

/** From the file's identity and times, so an unchanged image costs a stat, not a read. */
async function fileRevision(handle: FileHandle): Promise<{ revision: string; size: number }> {
  const stats = await handle.stat({ bigint: true })
  if (!stats.isFile()) {
    throw new ImageRefusal('not_an_image')
  }
  const revision = createHash('sha256')
    .update([stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':'))
    .digest('hex')
    .slice(0, 32)
  return { revision, size: Number(stats.size) }
}

async function readOpened(
  handle: FileHandle,
  args: ImageReadArgs
): Promise<AgentSessionReadVisualImageResult> {
  // A write landing mid-read could pair sniffed bytes with others; read again once, then refuse.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { revision, size } = await fileRevision(handle)
    if (size > Math.min(args.maxBytes ?? Infinity, NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES)) {
      throw new ImageRefusal('too_large')
    }
    const offset = args.offset ?? 0
    if (offset === 0 && args.knownRevision === revision) {
      return { ok: true, revision, unchanged: true }
    }
    // A renamed or linked non-image is never sent, whatever its name says.
    const mimeType = detectBrowserImageMimeType(await readLocalFilePrefix(handle, SNIFF_BYTES))
    if (!mimeType) {
      throw new ImageRefusal('not_an_image')
    }
    // A continuation past the end names no part of this file: the client starts over.
    if (offset > 0 && offset >= size) {
      throw new ImageRefusal('not_found')
    }
    const length = Math.min(size - offset, args.windowBytes ?? Infinity)
    const bytes = await readWindow(handle, offset, length)
    if ((await fileRevision(handle)).revision === revision) {
      return {
        ok: true,
        revision,
        mimeType,
        sizeBytes: size,
        offset,
        base64: bytes.toString('base64')
      }
    }
  }
  throw new ImageRefusal('denied')
}

async function readCandidate(
  path: string,
  args: ImageReadArgs
): Promise<AgentSessionReadVisualImageResult | null> {
  let handle: FileHandle
  try {
    // Automatic loads never wake a stopped WSL distro.
    const real = await guardWslUncPathAccess(path, () =>
      authorizedPath(path, args.folder, args.store, args.scratchOnly === true)
    )
    handle = await open(windowsFsPath(real), NATIVE_CHAT_VISUAL_OPEN_FLAGS)
  } catch (error) {
    if (isMissing(error)) {
      return null
    }
    throw error
  }
  try {
    return await readOpened(handle, args)
  } finally {
    await handle.close()
  }
}

/** One image, or the page of it from `offset`. Any fault a retry won't fix answers a refusal, so only that image shows as unavailable. */
export async function readNativeChatVisualImageFile(
  args: ImageReadArgs
): Promise<AgentSessionReadVisualImageResult> {
  try {
    for (const path of candidatePaths(args.folder, args.src)) {
      const read = await readCandidate(path, args)
      if (read) {
        return read
      }
    }
    return { ok: false, error: 'not_found' }
  } catch (error) {
    // Refused by the rule, a symlink swapped in after it (ELOOP), no permission, a stopped WSL distro.
    return { ok: false, error: error instanceof ImageRefusal ? error.refusal : 'denied' }
  }
}
