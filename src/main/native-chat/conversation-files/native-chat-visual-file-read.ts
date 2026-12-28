// Enforce visual containment on the host: direct regular files, no symlinks, bounded reads.

import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  NATIVE_CHAT_VISUAL_MAX_BYTES,
  NATIVE_CHAT_VISUAL_MAX_CLIPS,
  isNativeChatVisualAudioName,
  isNativeChatVisualFileName
} from '#shared/native-chat/visuals/native-chat-visual-directive'
import type {
  AgentSessionReadVisualResult,
  AgentSessionVisualReadError,
  NativeChatVisualAudio
} from '#shared/rpc-contract/structured-agent-session/agent-session-visual-params'
import { nativeChatVisualAttributes } from '#shared/native-chat/visuals/native-chat-visual-images'
import { visualAudioMimeType } from './native-chat-visual-audio-type'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { readLocalFileBounded } from '../../filesystem/local-file-io/local-regular-file-read'

// O_NOFOLLOW prevents final-component swaps; Windows relies on lstat and post-open identity checks.
export const NATIVE_CHAT_VISUAL_OPEN_FLAGS =
  constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)

const REVISION_HEX_LENGTH = 32

class VisualReadRefusal extends Error {
  constructor(readonly refusal: AgentSessionVisualReadError) {
    super(refusal)
  }
}

function refuse(refusal: AgentSessionVisualReadError): never {
  throw new VisualReadRefusal(refusal)
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino
}

/** Reject symlinks in either owned directory so they cannot redirect all reads. */
async function canonicalFolder(folder: string): Promise<string> {
  try {
    // Check parent first for deterministic broken-path refusals.
    const parentStats = await lstat(dirname(folder))
    const owned = [parentStats, await lstat(folder)]
    if (owned.some((stats) => stats.isSymbolicLink())) {
      refuse('outside_folder')
    }
    if (owned.some((stats) => !stats.isDirectory())) {
      refuse('not_found')
    }
    return await realpath(folder)
  } catch (error) {
    if (error instanceof VisualReadRefusal) {
      throw error
    }
    if (isENOENT(error) || errorCode(error) === 'ENOTDIR') {
      refuse('not_found')
    }
    throw error
  }
}

async function openVisual(candidate: string): Promise<FileHandle> {
  try {
    if ((await lstat(candidate)).isSymbolicLink()) {
      refuse('outside_folder')
    }
    return await open(candidate, NATIVE_CHAT_VISUAL_OPEN_FLAGS)
  } catch (error) {
    if (error instanceof VisualReadRefusal) {
      throw error
    }
    if (isENOENT(error) || errorCode(error) === 'ENOTDIR') {
      refuse('not_found')
    }
    // Open detected a symlink swap after lstat.
    if (errorCode(error) === 'ELOOP' || errorCode(error) === 'EMLINK') {
      refuse('outside_folder')
    }
    if (errorCode(error) === 'EISDIR') {
      refuse('not_a_file')
    }
    throw error
  }
}

/** Recheck both file containment and the owned directory to detect symlink swaps around the initial check. */
async function assertStillContained(
  folder: string,
  candidate: string,
  folderReal: string,
  file: string,
  opened: Stats
): Promise<void> {
  let resolved: string
  let current: Stats
  try {
    const [parentNow, folderNow, canonicalFolderNow] = await Promise.all([
      lstat(dirname(folder)),
      lstat(folder),
      lstat(folderReal)
    ])
    if (
      parentNow.isSymbolicLink() ||
      folderNow.isSymbolicLink() ||
      !sameFile(folderNow, canonicalFolderNow)
    ) {
      refuse('outside_folder')
    }
    resolved = await realpath(candidate)
    current = await lstat(candidate)
  } catch (error) {
    if (error instanceof VisualReadRefusal) {
      throw error
    }
    if (isENOENT(error)) {
      refuse('not_found')
    }
    throw error
  }
  // Case-insensitive volumes may return the stored filename case.
  if (
    dirname(resolved) !== folderReal ||
    basename(resolved).toLowerCase() !== file.toLowerCase() ||
    current.isSymbolicLink() ||
    !sameFile(current, opened)
  ) {
    refuse('outside_folder')
  }
}

function decodeVisualText(buffer: Buffer): string {
  if (buffer.includes(0)) {
    refuse('not_text')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    return refuse('not_text')
  }
}

export function nativeChatVisualRevision(buffer: Buffer, audio?: NativeChatVisualAudio[]): string {
  const hash = createHash('sha256').update(buffer)
  // A take can be replaced without changing the HTML.
  if (audio) {
    hash.update('\0audio')
    for (const clip of audio) {
      hash.update('\0').update(clip.src).update('\0').update(clip.base64)
    }
  }
  return hash.digest('hex').slice(0, REVISION_HEX_LENGTH)
}

async function readScratchBytes(
  folder: string,
  file: string,
  limit: number,
  audio = false
): Promise<Buffer> {
  const folderReal = await canonicalFolder(folder)
  const candidate = join(folderReal, file)
  if (dirname(candidate) !== folderReal) {
    refuse('outside_folder')
  }
  const handle = await openVisual(candidate)
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || (audio && stats.nlink !== 1)) {
      refuse('not_a_file')
    }
    if (stats.size > limit) {
      refuse('too_large')
    }
    await assertStillContained(folder, candidate, folderReal, file, stats)
    try {
      return await readLocalFileBounded(handle, limit, stats.size)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('File too large')) {
        refuse('too_large')
      }
      throw error
    }
  } finally {
    await handle.close()
  }
}

const MAX_CLIP_BYTES = 4 * 1024 * 1024
const MAX_AUDIO_BYTES = 12 * 1024 * 1024

async function readAudio(
  folder: string,
  html: string
): Promise<NativeChatVisualAudio[] | undefined> {
  if (!/<audio[\s/>]/i.test(html)) {
    return undefined
  }
  const seen = new Set<string>()
  const clips: NativeChatVisualAudio[] = []
  let remaining = MAX_AUDIO_BYTES
  for (const src of nativeChatVisualAttributes(html, 'audio', 'src')) {
    if (!remaining || seen.size >= NATIVE_CHAT_VISUAL_MAX_CLIPS) {
      break
    }
    if (seen.has(src) || !isNativeChatVisualAudioName(src)) {
      continue
    }
    seen.add(src)
    try {
      const bytes = await readScratchBytes(folder, src, Math.min(remaining, MAX_CLIP_BYTES), true)
      remaining -= bytes.length
      const mimeType = visualAudioMimeType(src, bytes)
      if (mimeType) {
        clips.push({ src, mimeType, base64: bytes.toString('base64') })
      }
    } catch {
      // A refused or missing clip leaves only its own player unavailable.
    }
  }
  return seen.size ? clips : undefined
}

/** Unexpected faults throw code-only errors; clients show unavailable without exposing host paths. */
export async function readNativeChatVisualFile(
  folder: string,
  file: string,
  knownRevision?: string,
  includeLocalAudio = false
): Promise<AgentSessionReadVisualResult> {
  try {
    if (!isNativeChatVisualFileName(file)) {
      refuse('outside_folder')
    }
    const buffer = await readScratchBytes(folder, file, NATIVE_CHAT_VISUAL_MAX_BYTES)
    const html = decodeVisualText(buffer)
    const audio = includeLocalAudio ? await readAudio(folder, html) : undefined
    const revision = nativeChatVisualRevision(buffer, audio)
    const sizeBytes = buffer.length
    // Keep the named folder path so the file-root selector matches exactly.
    const path = join(folder, file)
    return knownRevision === revision
      ? { ok: true, revision, sizeBytes, path, unchanged: true }
      : { ok: true, revision, sizeBytes, path, html, ...(audio ? { audio } : {}) }
  } catch (error) {
    if (error instanceof VisualReadRefusal) {
      return { ok: false, error: error.refusal }
    }
    throw new Error(`visual_read_failed:${errorCode(error) ?? 'unknown'}`, { cause: error })
  }
}
