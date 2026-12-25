import { constants as fsConstants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { isWindowsAbsolutePathLike } from '../../shared/file-access/cross-platform-path'
import { resolveGitMetadataPath } from '../../shared/git/metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../../shared/git/metadata/gitdir-marker-payload'
import {
  normalizeGitRemoteUrl,
  type GitRemoteIdentity
} from '../../shared/git/remotes/git-remote-identity'
import { parseOriginUrlFromGitConfig, sanitizeGitRemoteUrl } from './nested-repo-remote-url'
import type {
  NestedRepoCandidateInspectOptions,
  NestedRepoCandidateInspection
} from './nested-repo-scan-rules'

const MAX_GIT_POINTER_BYTES = 8 * 1024
const MAX_GIT_CONFIG_BYTES = 128 * 1024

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

/**
 * Byte-exact containment after dot resolution. Comparison keys fold NFC and case, which could
 * place an NFC-sibling or differently-cased repository's metadata inside the root; an absolute
 * pointer's `..` must not escape it either. Withholding on a mismatch is the safe direction.
 */
function isMetadataSourceInsideScanRoot(scanRoot: string, metadataSource: string): boolean {
  const resolve = (value: string): string =>
    (isWindowsAbsolutePathLike(value) ? win32 : posix).resolve('/', value)
  const root = resolve(scanRoot)
  const source = resolve(metadataSource)
  if (source === root) {
    return true
  }
  const boundary = root.endsWith('/') ? root : `${root}/`
  return source.startsWith(boundary)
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
  signal?: AbortSignal,
  options?: NestedRepoCandidateInspectOptions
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
    } else if (commonDir === null) {
      // Why: a verified gitdir whose common directory cannot be established (invalid commondir
      // target, missing objects/refs, or cancellation) is neither a plain repo nor a worktree.
      gitMetadataUnknown = true
    }
  } else if (!marker && (await hasValidCommonGitDirectory(dirPath, signal))) {
    commonDir = dirPath
  }

  let gitRemoteIdentity: GitRemoteIdentity | undefined
  if (commonDir && options?.withRemoteIdentity !== false) {
    // Why: origin metadata sourced outside the selected root is a disclosure, not the candidate's.
    const scanRoot = options?.scanRoot
    if (scanRoot === undefined || isMetadataSourceInsideScanRoot(scanRoot, commonDir)) {
      gitRemoteIdentity = await readOriginIdentityFromGitConfig(commonDir, signal)
    }
  }
  return {
    ...(isLinkedWorktree ? { isLinkedWorktree: true } : {}),
    ...(gitMetadataUnknown ? { gitMetadataUnknown: true } : {}),
    ...(gitRemoteIdentity ? { gitRemoteIdentity } : {})
  }
}
