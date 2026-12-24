import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { RemoteServerUpdateEntry } from '../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { shouldUseQuiboShell } from './quibo-shell-mode'

/** scripts/build-local-mac.sh names a build `1.4.214-local.<time>.<commit>`. */
const LOCAL_BUILD_VERSION = /[-.]local\.\d+\.([0-9a-f]{12})$/

function isSameBuild(serverVersion: string | null, clientCommit: string): boolean {
  const commit = serverVersion?.trim().match(LOCAL_BUILD_VERSION)?.[1]
  return commit !== undefined && clientCommit.startsWith(commit)
}

/**
 * A local build counts as a pre-release, so Orca takes it for older than a plain build of the same
 * commit. Returns the same map when no server needs correcting.
 */
export function withSameBuildsCurrent(
  entries: Map<string, RemoteServerUpdateEntry>,
  clientCommit: string
): Map<string, RemoteServerUpdateEntry> {
  let corrected = entries
  for (const [id, entry] of entries) {
    const { phase, currentVersion, clientVersion, targetVersion } = entry
    const comparedWithThisApp = targetVersion === null || targetVersion === clientVersion
    if (
      (phase === 'manual' || phase === 'available' || phase === 'current') &&
      clientVersion !== currentVersion &&
      comparedWithThisApp &&
      isSameBuild(currentVersion, clientCommit)
    ) {
      corrected = corrected === entries ? new Map(entries) : corrected
      corrected.set(id, {
        ...entry,
        phase: 'current',
        clientVersion: currentVersion,
        targetVersion: currentVersion
      })
    }
  }
  return corrected
}

let installed = false

function correctSameBuilds(): void {
  const { remoteServerUpdates } = useAppStore.getState()
  const corrected = withSameBuildsCurrent(remoteServerUpdates, ORCA_BUILD_COMMIT)
  if (corrected !== remoteServerUpdates) {
    useAppStore.setState({ remoteServerUpdates: corrected })
  }
}

/** Keeps "Update Quibo on the server host" away from a server that runs this very commit. */
export function installSameBuildCheck(): void {
  if (installed || !shouldUseQuiboShell(false)) {
    return
  }
  installed = true
  subscribeAppStoreKeys(['remoteServerUpdates'], correctSameBuilds)
  correctSameBuilds()
}
