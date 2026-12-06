import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isNetworkSharePath } from '../filesystem/access/automatic-load-path-text'
import { stripWin32LongPathPrefix } from '../../../shared/file-access/windows-path-access'

const STAT_TIMEOUT_MS = 1_000
let probeInFlight = false

/**
 * The folder an attachment picker opens in: the composer's workspace, when the caller knows one and it
 * is a local directory. An unknown or vanished path reads as "no preference" so the picker still opens,
 * rather than failing the dialog.
 */
export async function attachmentDialogDefaultPath(candidate: unknown): Promise<string | undefined> {
  if (typeof candidate !== 'string') {
    return undefined
  }
  if (candidate.trim().length === 0 || !isAbsolute(candidate)) {
    return undefined
  }
  // A UNC path is absolute, but statting one dials the remote host first and Windows may offer the
  // user's credentials during that call. Only local folders are a preference here.
  if (isRejectedNetworkShare(candidate)) {
    return undefined
  }
  // Async and capped: a hung network mount must not freeze the main thread before the dialog opens.
  try {
    return (await statWithTimeout(candidate))?.isDirectory() ? candidate : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether a path names a network share. A device-namespace UNC path (`\\?\UNC\host\share`) hides the
 * host behind its verbatim prefix, so strip it before the guard, which would otherwise let it reach stat.
 */
export function isRejectedNetworkShare(
  path: string,
  isShare: (path: string) => boolean = isNetworkSharePath
): boolean {
  return isShare(stripWin32LongPathPrefix(path))
}

async function statWithTimeout(path: string): Promise<{ isDirectory(): boolean } | undefined> {
  // A timed-out stat still owns a libuv worker until the filesystem answers.
  if (probeInFlight) {
    return undefined
  }
  probeInFlight = true
  const probe = stat(path).finally(() => {
    probeInFlight = false
  })
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      probe,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, STAT_TIMEOUT_MS, undefined)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
