// Apart from daemon-socket-endpoint-path, which every small worker's shared chunk carries.
import { access } from 'node:fs/promises'
import { posix } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { unixSocketPathFits } from '#shared/network/unix-socket-path-limit'
import { shortDaemonSocketDir } from './daemon-socket-endpoint-path'

/** Left in a runtime dir whose filesystem refused a socket bind, so every caller resolves the short path. */
export const SOCKET_BIND_REFUSED_MARKER = '.socket-bind-refused'

// Held in memory so resolving a socket path never touches the disk.
const refusedRuntimeDirs = new Set<string>()

/** The daemon's process writes the marker, so async callers read it before resolving a path. */
export async function loadDaemonSocketBindRefusal(runtimeDir: string): Promise<boolean> {
  try {
    await access(posix.join(runtimeDir, SOCKET_BIND_REFUSED_MARKER))
    refusedRuntimeDirs.add(runtimeDir)
  } catch (error) {
    // A network home can fail transiently; only a missing marker clears a known refusal.
    if (isFileMissing(error)) {
      refusedRuntimeDirs.delete(runtimeDir)
    }
  }
  return refusedRuntimeDirs.has(runtimeDir)
}

export function resolveDaemonUnixSocketPath(
  runtimeDir: string,
  socketName: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.()
): string {
  const preferred = posix.join(runtimeDir, socketName)
  if (
    uid === undefined ||
    (unixSocketPathFits(preferred, platform === 'darwin' ? 'darwin' : 'linux') &&
      !refusedRuntimeDirs.has(runtimeDir))
  ) {
    return preferred
  }
  return posix.join(shortDaemonSocketDir(runtimeDir, uid), socketName)
}
