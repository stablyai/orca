import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  releaseAssetPolicyChannelForAppVersion,
  type ReleaseAssetPolicyChannel
} from '../remote-policies/release-asset-policy-live-update'

export function bunAotCliEnabledMarkerPath(userDataPath: string, appVersion: string): string {
  return join(userDataPath, 'runtime', 'bun-aot', appVersion, '.cli-enabled')
}

export async function syncBunAotCliMarker(options: {
  userDataPath: string
  appVersion: string
  enabled: boolean
  binaryPresent: boolean
}): Promise<void> {
  const markerPath = bunAotCliEnabledMarkerPath(options.userDataPath, options.appVersion)
  if (options.enabled && options.binaryPresent) {
    await mkdir(dirname(markerPath), { recursive: true }).catch(() => {})
    await writeFile(markerPath, '1\n').catch(() => {})
  } else {
    await rm(markerPath, { force: true }).catch(() => {})
  }
}

export async function revokeAllBunAotCliMarkers(
  userDataPath: string,
  channel?: ReleaseAssetPolicyChannel
): Promise<void> {
  const rootDir = join(userDataPath, 'runtime', 'bun-aot')
  const entries = await readdir(rootDir, { withFileTypes: true }).catch(() => [])
  await Promise.all(
    entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          (channel === undefined || releaseAssetPolicyChannelForAppVersion(entry.name) === channel)
      )
      .map((entry) =>
        rm(join(rootDir, entry.name, '.cli-enabled'), { force: true }).catch(() => {})
      )
  )
}

export type BunAotCliRevokeScope = 'version' | 'all' | ReleaseAssetPolicyChannel

/** Runs marker updates for one app version in order, reading the setting when each one runs.
 *  An update queued while the runtime was on cannot restore the marker after opt-out. */
export function createBunAotCliMarkerSync(options: {
  userDataPath: string
  appVersion: string
  isEnabled: () => boolean
  hasBinary: () => Promise<boolean>
  getRevokeScope?: () => BunAotCliRevokeScope
}): (knownBinaryPresent?: boolean) => Promise<void> {
  const { userDataPath, appVersion } = options
  let queue: Promise<void> = Promise.resolve()
  return (knownBinaryPresent) => {
    queue = queue.then(async () => {
      const enabled = options.isEnabled()
      if (!enabled) {
        const scope = options.getRevokeScope?.() ?? 'version'
        if (scope === 'version') {
          await syncBunAotCliMarker({
            userDataPath,
            appVersion,
            enabled: false,
            binaryPresent: false
          })
        } else if (scope === 'all') {
          await revokeAllBunAotCliMarkers(userDataPath)
        } else {
          await revokeAllBunAotCliMarkers(userDataPath, scope)
        }
        return
      }
      const binaryPresent = knownBinaryPresent ?? (await options.hasBinary())
      await syncBunAotCliMarker({
        userDataPath,
        appVersion,
        enabled: true,
        binaryPresent
      })
    })
    return queue
  }
}
