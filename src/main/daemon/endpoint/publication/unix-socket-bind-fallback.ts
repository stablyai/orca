import { posix } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import {
  ensureDaemonSocketDirAsync,
  SHORT_DAEMON_SOCKET_DIR_PREFIX,
  shortDaemonSocketDir
} from './daemon-socket-endpoint-path'

/** Only a refused socket bind pays for fallback directories; ordinary startup never probes them. */
export async function createUnixSocketBindFallback(
  endpoint: string,
  error: unknown
): Promise<string | null> {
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
  await ensureDaemonSocketDirAsync(fallback, uid)
  return fallback
}
