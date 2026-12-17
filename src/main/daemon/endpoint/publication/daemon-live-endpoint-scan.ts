import { readdir } from 'node:fs/promises'
import { hasErrorCode } from '../identity/daemon-process-inspection'
import { endpointIsProvenDead, probeSocketConnect } from './daemon-endpoint-probe'
import { shortDaemonSocketDir } from './daemon-socket-endpoint-path'
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness'
import { getDaemonSocketPath } from '../../launch/daemon-spawner'
import {
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'

const DAEMON_ARTIFACT_PATTERN = /^daemon-v(\d+)\.(?:pid|token|sock)$/

async function readDirOrMissing(dir: string): Promise<string[] | 'missing' | 'error'> {
  try {
    return await readdir(dir)
  } catch (error) {
    return hasErrorCode(error, 'ENOENT') ? 'missing' : 'error'
  }
}

/**
 * Non-spawning probe for any live or unverifiable daemon generation (current, legacy, or newer)
 * in `runtimeDir`. Fails closed (returns true) on unreadable directories, unproven sockets, or unproven PIDs.
 */
export async function hasLiveOrUnprovenDaemonInDir(
  runtimeDir: string,
  options: { checkCurrentSocket?: boolean } = {}
): Promise<boolean> {
  const uid = process.getuid?.()
  const dirs = [runtimeDir, ...(uid === undefined ? [] : [shortDaemonSocketDir(runtimeDir, uid)])]
  const versions = new Set<number>()
  const dirResults = await Promise.all(dirs.map(readDirOrMissing))
  for (const entries of dirResults) {
    if (entries === 'error') {
      return true
    }
    if (entries === 'missing') {
      continue
    }
    for (const name of entries) {
      const match = DAEMON_ARTIFACT_PATTERN.exec(name)
      if (!match) {
        continue
      }
      const version = Number(match[1])
      if (Number.isSafeInteger(version) && version > 0) {
        versions.add(version)
      }
    }
  }
  const verifyRecordsAfterPipes =
    process.platform === 'win32' && options.checkCurrentSocket !== false && versions.size === 0
  if (options.checkCurrentSocket !== false) {
    versions.add(PROTOCOL_VERSION)
    // Windows named pipes do not appear in runtimeDir listings; probe known previous generations too.
    if (process.platform === 'win32') {
      for (const version of PREVIOUS_DAEMON_PROTOCOL_VERSIONS) {
        versions.add(version)
      }
    }
  }
  if (versions.size === 0) {
    return false
  }
  const checks = await Promise.all(
    [...versions].map(async (version) => {
      const [socketOutcome, pidMayRun] = await Promise.all([
        probeSocketConnect(getDaemonSocketPath(runtimeDir, version)),
        verifyRecordsAfterPipes ? false : legacyDaemonMayStillRun(runtimeDir, version)
      ])
      return !endpointIsProvenDead(socketOutcome) || pidMayRun
    })
  )
  if (checks.some(Boolean)) {
    return true
  }
  return (
    verifyRecordsAfterPipes &&
    hasLiveOrUnprovenDaemonInDir(runtimeDir, { checkCurrentSocket: false })
  )
}
