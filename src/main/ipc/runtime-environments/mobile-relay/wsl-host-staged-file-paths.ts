import { findWslHostDeployment } from '../../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import { toWindowsWslPath } from '../../../../shared/file-access/wsl-paths'
import { DROP_STAGING_RELATIVE_DIR } from '../../../../shared/file-import/drop-staging-ignore'
import type { HostedBrowserStagedFiles } from '../../../runtime/mobile-desktop-relay/hosted-browser-page-route'

const STAGING_SEGMENT = `/${DROP_STAGING_RELATIVE_DIR}/`

/** A WSL host stages a page's files in its distro as Linux paths; this Windows desktop renders the
 *  page and opens them through the distro's share. Null for any other server, which stages files
 *  where its pages open them. Reads the saved host record and the in-memory host status only: no
 *  process, and no wake: a host that isn't ready is refused, so its share is never touched. */
export function wslHostStagedFilePaths(
  userDataPath: string,
  environmentId: string,
  files: readonly string[],
  host: { platform?: NodeJS.Platform; ready: (environmentId: string) => boolean }
): HostedBrowserStagedFiles | null {
  if ((host.platform ?? process.platform) !== 'win32') {
    return null
  }
  let distro: string | undefined
  try {
    distro = findWslHostDeployment(userDataPath, environmentId)?.distro
  } catch {
    return null
  }
  const shareDistro = distro
  if (!shareDistro) {
    return null
  }
  if (!host.ready(environmentId)) {
    return {
      refused: { code: 'remote_runtime_unavailable', message: 'The WSL host is not running' }
    }
  }
  if (!files.every(isStagedLinuxPath)) {
    return {
      refused: { code: 'invalid_argument', message: 'Only files staged for the page can be opened' }
    }
  }
  return { files: files.map((file) => toWindowsWslPath(file, shareDistro)) }
}

/** An absolute Linux path in a worktree's drop staging folder: never a drive under /mnt, a relative
 *  or Windows path, or one that climbs out with `..`. */
function isStagedLinuxPath(file: string): boolean {
  if (!file.startsWith('/') || file.includes('\\') || file.includes('\0')) {
    return false
  }
  const segments = file.split('/').slice(1)
  if (segments[0] === 'mnt' || segments.some((s) => s === '' || s === '.' || s === '..')) {
    return false
  }
  const staging = file.indexOf(STAGING_SEGMENT)
  return staging > 0 && staging + STAGING_SEGMENT.length < file.length
}
