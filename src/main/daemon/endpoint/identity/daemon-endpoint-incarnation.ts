import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { ExactDaemonIncarnation } from './daemon-incarnation-evidence-types'
import { parseDaemonPidOwner, type ParsedDaemonPid } from './daemon-pid-file-parse'

export type DaemonPidOwner = Pick<ParsedDaemonPid, 'pid' | 'startedAtMs' | 'launchNonce'>

export function sameEndpointIdentity(left: DaemonPidOwner, right: DaemonPidOwner): boolean {
  return (
    left.pid === right.pid &&
    left.startedAtMs === right.startedAtMs &&
    left.launchNonce === right.launchNonce
  )
}

export function exactDaemonIncarnationForPidRecord(
  identity: DaemonEndpointIdentity,
  pidRecord: ParsedDaemonPid | null
): ExactDaemonIncarnation {
  const recordMatches =
    pidRecord?.pid === identity.pid &&
    pidRecord.startedAtMs === identity.startedAtMs &&
    pidRecord.launchNonce === identity.launchNonce
  const launchSocketPath =
    (recordMatches ? pidRecord.launchSocketPath : undefined) ?? identity.launchSocketPath
  const launchTokenPath =
    (recordMatches ? pidRecord.launchTokenPath : undefined) ?? identity.launchTokenPath
  return {
    identity: { ...identity },
    ...(launchSocketPath ? { launchSocketPath } : {}),
    ...(launchTokenPath ? { launchTokenPath } : {}),
    ...(process.platform === 'linux' &&
    recordMatches &&
    pidRecord.linuxStartTicks &&
    pidRecord.bootId
      ? {
          linuxStartTicks: pidRecord.linuxStartTicks,
          bootId: pidRecord.bootId
        }
      : {})
  }
}

export function readDaemonPidRecord(pidPath: string | null): ParsedDaemonPid | null {
  if (!pidPath) {
    return null
  }
  try {
    return parseDaemonPidOwner(readFileSync(pidPath, 'utf8'))
  } catch {
    return null
  }
}

/** For paths that must not block the main process, such as per-launch telemetry. */
export async function readDaemonPidRecordAsync(
  pidPath: string | null
): Promise<ParsedDaemonPid | null> {
  if (!pidPath) {
    return null
  }
  try {
    return parseDaemonPidOwner(await readFile(pidPath, 'utf8'))
  } catch {
    return null
  }
}
