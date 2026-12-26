import { readFile, realpath } from 'node:fs/promises'
import { posix } from 'node:path'
import { WslHostWindowsDriveRefusalError } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { isWslHostOrcadProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  parseWindowsDriveMountInfo,
  type WindowsDriveMount
} from '../../../wsl/filesystem/wsl-guest-drive-mountinfo'

export type WslHostWindowsDriveGuardDeps = {
  isWslHost: () => boolean
  readMounts: () => Promise<readonly WindowsDriveMount[]>
  realpath: (path: string) => Promise<string>
}

const defaultDeps: WslHostWindowsDriveGuardDeps = {
  isWslHost: () => isWslHostOrcadProcess(),
  // Read per check (project adds only), so a drive mounted after orcad started is still caught.
  readMounts: async () =>
    parseWindowsDriveMountInfo(await readFile('/proc/self/mountinfo', 'utf8').catch(() => '')),
  realpath: (path) => realpath(path)
}

/** WSL-host orcad only: refuse a project on a Windows drive mount, including through a symlink. SSH hosts never set the WSL-host marker. */
export async function refuseWslHostWindowsDrivePath(
  path: string,
  deps: WslHostWindowsDriveGuardDeps = defaultDeps
): Promise<void> {
  const found = await findWslHostWindowsDrivePath(path, deps)
  if (found) {
    throw new WslHostWindowsDriveRefusalError(found.windowsPath)
  }
}

/** WSL-host orcad only: the Windows drive mounts, read now; none off a WSL host. */
export async function readWslHostWindowsDriveMounts(
  deps: WslHostWindowsDriveGuardDeps = defaultDeps
): Promise<readonly WindowsDriveMount[]> {
  return deps.isWslHost() ? deps.readMounts() : []
}

/** The mount that owns `path` as spelled, without resolving links. */
function windowsDriveMountOf(
  path: string,
  mounts: readonly WindowsDriveMount[]
): { normalized: string; mount: WindowsDriveMount } | null {
  const normalized = posix.normalize(path).replace(/(.)\/+$/, '$1')
  // The innermost mount owns the path.
  const mount = mounts
    .filter(
      (entry) => normalized === entry.mountPoint || normalized.startsWith(`${entry.mountPoint}/`)
    )
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0]
  return mount ? { normalized, mount } : null
}

/** Whether `path`, as spelled, is a drive mount or inside one; links are not followed. */
export function isSpelledOnWindowsDriveMount(
  path: string,
  mounts: readonly WindowsDriveMount[]
): boolean {
  return windowsDriveMountOf(path, mounts) !== null
}

/** WSL-host orcad only: the Windows path behind a drive-mounted `path` (null spelling when the mount does not say); null off a drive or off a WSL host. */
export async function findWslHostWindowsDrivePath(
  path: string,
  deps: WslHostWindowsDriveGuardDeps = defaultDeps
): Promise<{ windowsPath: string | null } | null> {
  const mounts = await readWslHostWindowsDriveMounts(deps)
  if (mounts.length === 0) {
    return null
  }
  // A missing path cannot resolve; its spelling is still checked.
  const resolved = await deps.realpath(path).catch(() => null)
  for (const candidate of resolved ? [path, resolved] : [path]) {
    const owned = windowsDriveMountOf(candidate, mounts)
    if (owned) {
      return { windowsPath: windowsPathFor(owned.normalized, owned.mount) }
    }
  }
  return null
}

function windowsPathFor(linuxPath: string, mount: WindowsDriveMount): string | null {
  if (!mount.windowsRoot) {
    return null
  }
  const tail = linuxPath.slice(mount.mountPoint.length).replace(/^\/+/, '')
  return `${mount.windowsRoot}${tail.split('/').join('\\')}`
}
