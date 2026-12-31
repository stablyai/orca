import { writeFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import {
  ensureDaemonSocketDirAsync,
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from './daemon-socket-endpoint-path'
import { SOCKET_BIND_REFUSED_MARKER } from './daemon-unix-socket-path'

/** True when `endpoint`'s filesystem cannot hold sockets and the short path has not been tried. */
function isUnixSocketBindRefusal(endpoint: string, error: unknown, uid: number): boolean {
  return (
    process.platform !== 'win32' &&
    typeof error === 'object' &&
    error !== null &&
    'syscall' in error &&
    error.syscall === 'listen' &&
    ['ENOTSUP', 'EOPNOTSUPP'].includes(errnoCodeOrUnknown(error)) &&
    !endpoint.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`)
  )
}

/** The daemon cannot move a path its launcher chose, so it records the refusal for the next resolve. */
export async function recordUnixSocketBindRefusal(
  socketPath: string,
  error: unknown
): Promise<void> {
  const uid = process.getuid?.()
  if (uid === undefined || !isUnixSocketBindRefusal(socketPath, error, uid)) {
    return
  }
  try {
    await writeFile(posix.join(posix.dirname(socketPath), SOCKET_BIND_REFUSED_MARKER), '', {
      mode: 0o600
    })
  } catch {
    // The listen error still fails startup.
  }
}

/** Only a refused socket bind pays for fallback directories; ordinary startup never probes them. */
export async function createUnixSocketBindFallback(
  endpoint: string,
  error: unknown
): Promise<string | null> {
  const uid = process.getuid?.()
  if (uid === undefined || !isUnixSocketBindRefusal(endpoint, error, uid)) {
    return null
  }
  const fallback = posix.join(
    shortDaemonSocketDir(posix.dirname(endpoint), uid),
    posix.basename(endpoint)
  )
  await ensureDaemonSocketDirAsync(fallback, uid)
  return fallback
}
