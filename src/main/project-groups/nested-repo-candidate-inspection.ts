import { constants as fsConstants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { resolveGitMetadataPath } from '../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../shared/git/metadata/gitdir-marker-payload'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../shared/git/remotes/git-remote-identity'
import type { NestedRepoCandidateInspection } from './nested-repo-scan-rules'

const MAX_GIT_POINTER_BYTES = 8 * 1024
const MAX_GIT_CONFIG_BYTES = 128 * 1024
const SAFE_REMOTE_URL_SCHEMES = new Set(['http:', 'https:', 'ssh:', 'git:'])

async function lstatWithSignal(
  targetPath: string,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  if (signal?.aborted) {
    return null
  }
  try {
    return await waitForPromiseWithSignal(lstat(targetPath), signal)
  } catch {
    return null
  }
}

/** Read a bounded non-symlink regular file without blocking on FIFOs or special devices. */
async function readBoundedRegularFile(
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<string | null> {
  if (signal?.aborted) {
    return null
  }
  const initialStat = await lstatWithSignal(filePath, signal)
  if (!initialStat || !initialStat.isFile() || initialStat.size > maxBytes) {
    return null
  }
  const openFlags =
    fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0)
  const openPromise = open(filePath, openFlags)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await waitForPromiseWithSignal(openPromise, signal)
    const fdStat = await waitForPromiseWithSignal(handle.stat(), signal)
    if (!fdStat.isFile() || fdStat.size > maxBytes) {
      return null
    }
    const buffer = Buffer.allocUnsafe(maxBytes + 1)
    let totalRead = 0
    while (totalRead <= maxBytes) {
      if (signal?.aborted) {
        return null
      }
      const { bytesRead } = await waitForPromiseWithSignal(
        handle.read(buffer, totalRead, maxBytes + 1 - totalRead, totalRead),
        signal
      )
      if (bytesRead === 0) {
        break
      }
      totalRead += bytesRead
    }
    if (totalRead > maxBytes) {
      return null
    }
    return buffer.subarray(0, totalRead).toString('utf8')
  } catch {
    return null
  } finally {
    if (handle === null) {
      // Why: an abandoned wait must not leak a handle that settles after cancellation.
      void openPromise.then((lateHandle) => lateHandle.close()).catch(() => {})
    } else {
      await handle.close().catch(() => {})
    }
  }
}

async function hasValidCommonGitDirectory(gitDir: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  const [dirStat, head, objects, refs] = await Promise.all([
    lstatWithSignal(gitDir, signal),
    lstatWithSignal(join(gitDir, 'HEAD'), signal),
    lstatWithSignal(join(gitDir, 'objects'), signal),
    lstatWithSignal(join(gitDir, 'refs'), signal)
  ])
  return (
    dirStat?.isDirectory() === true &&
    head?.isFile() === true &&
    objects?.isDirectory() === true &&
    refs?.isDirectory() === true
  )
}

function parseGitConfigStringValue(rawValue: string): string | null {
  let inDoubleQuote = false
  let escaped = false
  let out = ''
  let lastSignificantLength = 0

  for (let i = 0; i < rawValue.length; i++) {
    const char = rawValue[i]
    if (escaped) {
      escaped = false
      switch (char) {
        case '"':
        case '\\':
          out += char
          break
        case 't':
          out += '\t'
          break
        case 'n':
          out += '\n'
          break
        case 'b':
          out += '\b'
          break
        default:
          return null
      }
      lastSignificantLength = out.length
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '"') {
      inDoubleQuote = !inDoubleQuote
      // Closing a double quote pins any whitespace that was inside the quoted span.
      lastSignificantLength = out.length
      continue
    }
    if (!inDoubleQuote && (char === '#' || char === ';')) {
      break
    }
    if (!inDoubleQuote && (char === ' ' || char === '\t' || char === '\r')) {
      if (out.length === 0) {
        continue
      }
      out += char
      continue
    }
    out += char
    lastSignificantLength = out.length
  }

  if (inDoubleQuote || escaped) {
    return null
  }
  const value = out.slice(0, lastSignificantLength)
  return value.length > 0 ? value : null
}

export function parseOriginUrlFromGitConfig(config: string): string | null {
  let inOriginRemote = false
  for (const line of config.split(/\r?\n/)) {
    const section = line.match(/^\s*\[([^\]]+)\]/)
    if (section) {
      const header = section[1].trim()
      // Why: Git remote names are case-sensitive even though the section keyword is not.
      const remoteSection = header.match(/^remote\s+"(.+)"$/i)
      inOriginRemote = remoteSection !== null && remoteSection[1] === 'origin'
      continue
    }
    if (!inOriginRemote) {
      continue
    }
    const urlMatch = line.match(/^\s*url\s*=\s*(.*)$/i)
    if (urlMatch) {
      return parseGitConfigStringValue(urlMatch[1])
    }
  }
  return null
}

/** Strip embedded credentials from remote URLs before returning discovery metadata across host boundaries. */
export function sanitizeGitRemoteUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (!SAFE_REMOTE_URL_SCHEMES.has(parsed.protocol)) {
        return null
      }
      parsed.password = ''
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        parsed.username = ''
      }
      return parsed.toString()
    } catch {
      return null
    }
  }
  // SCP-style remote (`git@host:org/repo.git`) carries no password slot; reject malformed values.
  if (/^([^@\s:]+@)?([^:\s]+):(.+)$/.test(trimmed)) {
    return trimmed
  }
  return null
}

async function readOriginIdentityFromGitConfig(
  commonDir: string,
  signal?: AbortSignal
): Promise<GitRemoteIdentity | undefined> {
  const config = await readBoundedRegularFile(
    join(commonDir, 'config'),
    MAX_GIT_CONFIG_BYTES,
    signal
  )
  if (config === null) {
    return undefined
  }
  const parsedUrl = parseOriginUrlFromGitConfig(config)
  const sanitizedUrl = parsedUrl ? sanitizeGitRemoteUrl(parsedUrl) : null
  const canonicalKey = sanitizedUrl ? normalizeGitRemoteUrl(sanitizedUrl) : null
  return canonicalKey && sanitizedUrl
    ? { canonicalKey, remoteName: 'origin', remoteUrl: sanitizedUrl }
    : undefined
}

export async function inspectLocalGitCandidate(
  dirPath: string,
  signal?: AbortSignal
): Promise<NestedRepoCandidateInspection> {
  if (signal?.aborted) {
    return {}
  }
  const dotGitPath = join(dirPath, '.git')
  const marker = await lstatWithSignal(dotGitPath, signal)

  let isLinkedWorktree = false
  let gitMetadataUnknown = false
  let commonDir: string | null = null

  if (marker?.isDirectory()) {
    if (await hasValidCommonGitDirectory(dotGitPath, signal)) {
      commonDir = dotGitPath
    }
  } else if (marker?.isFile()) {
    const rawPointer = await readBoundedRegularFile(dotGitPath, MAX_GIT_POINTER_BYTES, signal)
    const payload = rawPointer ? parseGitdirMarkerPayload(rawPointer) : null
    const gitDir = payload ? resolveGitMetadataPath(dirPath, payload) : null
    let gitdirVerified = false
    if (gitDir) {
      const [gitDirStat, headStat] = await Promise.all([
        lstatWithSignal(gitDir, signal),
        lstatWithSignal(join(gitDir, 'HEAD'), signal)
      ])
      gitdirVerified = gitDirStat?.isDirectory() === true && headStat?.isFile() === true
      if (gitdirVerified) {
        const commonPointer = await readBoundedRegularFile(
          join(gitDir, 'commondir'),
          MAX_GIT_POINTER_BYTES,
          signal
        )
        if (commonPointer !== null) {
          const resolvedCommon = commonPointer.trim()
            ? resolveGitMetadataPath(gitDir, commonPointer.trim())
            : null
          if (resolvedCommon && (await hasValidCommonGitDirectory(resolvedCommon, signal))) {
            isLinkedWorktree = true
            commonDir = resolvedCommon
          }
        } else if (await hasValidCommonGitDirectory(gitDir, signal)) {
          commonDir = gitDir
        }
      }
    }
    if (!gitdirVerified) {
      // Why: an unreadable gitdir pointer leaves the worktree state unverifiable.
      gitMetadataUnknown = true
    }
  } else if (!marker && (await hasValidCommonGitDirectory(dirPath, signal))) {
    commonDir = dirPath
  }

  const gitRemoteIdentity = commonDir
    ? await readOriginIdentityFromGitConfig(commonDir, signal)
    : undefined
  return {
    ...(isLinkedWorktree ? { isLinkedWorktree: true } : {}),
    ...(gitMetadataUnknown ? { gitMetadataUnknown: true } : {}),
    ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
  }
}
