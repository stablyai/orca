import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import {
  daemonProtocolDowngradeError,
  isDaemonProtocolDowngrade,
  readManifestDaemonProtocolVersion
} from '#shared/updater/daemon-protocol-downgrade'
import type { UpdaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { PlatformManifestStatus } from './updater-release-readiness'

export function isHeldForDaemonProtocol(
  currentVersion: string,
  runningProtocol: number,
  targetVersion: string,
  manifest: PlatformManifestStatus
): boolean {
  return (
    manifest.readiness === 'ready' &&
    isDaemonProtocolDowngrade({
      runningVersion: currentVersion,
      runningProtocol,
      targetVersion,
      targetProtocol: manifest.daemonProtocolVersion
    })
  )
}

/** Rechecks the manifest electron-updater actually loaded. */
export function updateInfoDaemonProtocolError(info: {
  version: string
}): UpdaterCodedMessage | null {
  return daemonProtocolDowngradeError({
    runningVersion: getAppEnvironment().getVersion(),
    runningProtocol: PROTOCOL_VERSION,
    targetVersion: info.version,
    targetProtocol: readManifestDaemonProtocolVersion(info)
  })
}

export function holdForDaemonProtocol(tag: string, currentVersion: string): 'not-available' {
  console.info(
    `[updater] release ${tag} held: older daemon protocol than current=${currentVersion}`
  )
  return 'not-available'
}
