import { posix } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import {
  ensureDaemonSocketDir,
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from './daemon-socket-endpoint-path'

/** Only a refused socket bind pays for fallback directories; ordinary startup never probes them. */
export function createUnixSocketBindFallback(endpoint: string, error: unknown): string | null {
  const uid = process.getuid?.()
  if (
    process.platform === 'win32' ||
    uid === undefined ||
    typeof error !== 'object' ||
    error === null ||
    !('syscall' in error) ||
    error.syscall !== 'listen' ||
    !['ENOTSUP', 'EOPNOTSUPP'].includes(errnoCodeOrUnknown(error)) ||
    endpoint.startsWith(`${SHORT_DAEMON_SOCKET_DIR_PREFIX}${uid}/`)
  ) {
    return null
  }
  const fallback = posix.join(
    shortDaemonSocketDir(posix.dirname(endpoint), uid),
    posix.basename(endpoint)
  )
  ensureDaemonSocketDir(fallback, uid)
  return fallback
}
