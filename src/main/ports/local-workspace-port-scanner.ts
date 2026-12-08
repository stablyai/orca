import type {
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '../../shared/workspace/ports/workspace-ports'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from './advertised-url-watcher'
import {
  attributePortsToWorkspaces,
  compareWorkspacePorts,
  enrichPort,
  refreshMissingTrackedWorktreeAliases,
  resolveCachedWorkspacePortProbes,
  resolveWorkspacePortProbes,
  reconcileAdvertisedUrls
} from './local-workspace-port-attribution'
import { scanPlatformListeningPorts } from './local-workspace-platform-port-scanner'
import { hostManagedListenerConfig, isHostManagedListener } from './host-managed-listeners'
import {
  getWorkspacePortScanCooldown,
  isWorkspacePortScanCommandTimeout,
  makeUnavailableWorkspacePortScan,
  recordWorkspacePortScanSuccess,
  recordWorkspacePortScanTimeout,
  warnWorkspacePortScanFailure,
  type WorkspacePortScanOptions
} from './local-workspace-port-scan-state'
const MAX_PORTS = 200

export async function scanWorkspacePorts(
  worktrees: readonly WorkspacePortProbe[],
  urlWatcher: Pick<AdvertisedUrlWatcher, 'lookup' | 'reconcileWorkspaces'> &
    Partial<Pick<AdvertisedUrlWatcher, 'getTrackedWorktreeIds'>> = advertisedUrlWatcher,
  options: WorkspacePortScanOptions = {}
): Promise<WorkspacePortScanResult> {
  const cooldown = getWorkspacePortScanCooldown()
  if (cooldown.isCoolingDown) {
    return makeUnavailableWorkspacePortScan(
      `Port scanning is temporarily paused after a command timeout. Retrying in ${Math.ceil(
        cooldown.remainingMs / 1000
      )}s.`
    )
  }

  try {
    const { ports: rawPorts, metadataAvailable } = await scanPlatformListeningPorts(options)
    recordWorkspacePortScanSuccess()
    const hostManaged = hostManagedListenerConfig()
    const managedFlags = await Promise.all(
      rawPorts.map((port) => isHostManagedListener(port, hostManaged))
    )
    const managed = new Set(
      rawPorts
        .filter((_, index) => managedFlags[index])
        .map((port) => `${port.host}:${port.port}:${port.pid ?? 'unknown'}`)
    )
    // Orca's own listeners (runtime socket, hook server) run with a workspace in their command line but are not its servers.
    const attributionPorts = rawPorts.map((port) =>
      port.pid === process.pid ? { ...port, cwd: undefined, commandLine: undefined } : port
    )
    let attributedPorts: ReturnType<typeof attributePortsToWorkspaces>
    let complete: boolean
    let scannedWorktreeIds: ReadonlySet<string> | undefined
    let normalizedWorktrees: readonly { worktree: WorkspacePortProbe; normalizedPath: string }[]
    if (options.probeCache && !options.requireMetadata) {
      const resolved = await resolveCachedWorkspacePortProbes(options.probeCache)
      complete = resolved.complete
      scannedWorktreeIds = resolved.worktreeIds
      normalizedWorktrees = options.probeCache.normalized
      attributedPorts = attributePortsToWorkspaces(
        attributionPorts,
        normalizedWorktrees,
        resolved.getIndex
      )
      if (
        metadataAvailable &&
        complete &&
        rawPorts.length > 0 &&
        urlWatcher.getTrackedWorktreeIds
      ) {
        const refreshed = await refreshMissingTrackedWorktreeAliases(
          options.probeCache,
          urlWatcher.getTrackedWorktreeIds(),
          attributedPorts,
          resolved.freshlyResolvedPaths
        )
        if (!refreshed.complete) {
          complete = false
        }
        if (refreshed.aliasChanged) {
          attributedPorts = attributePortsToWorkspaces(
            attributionPorts,
            normalizedWorktrees,
            resolved.getIndex
          )
        }
      }
    } else {
      const resolved = await resolveWorkspacePortProbes(worktrees, options.requireMetadata)
      complete = resolved.complete
      normalizedWorktrees = resolved.probes
      attributedPorts = attributePortsToWorkspaces(attributionPorts, normalizedWorktrees)
    }
    // Missing metadata cannot prove listener loss; eviction would discard URLs only PTY output can restore (#11161).
    if (metadataAvailable && complete) {
      reconcileAdvertisedUrls(attributedPorts, normalizedWorktrees, urlWatcher, scannedWorktreeIds)
    }
    const ports = attributedPorts
      .map((port) => {
        const enriched = enrichPort(port, urlWatcher)
        return managed.has(enriched.id) ? { ...enriched, hostManaged: true as const } : enriched
      })
      .sort(compareWorkspacePorts)
      .slice(0, MAX_PORTS)
    return { platform: process.platform, scannedAt: Date.now(), ports }
  } catch (error) {
    if (isWorkspacePortScanCommandTimeout(error)) {
      recordWorkspacePortScanTimeout()
    }
    warnWorkspacePortScanFailure(error)
    return makeUnavailableWorkspacePortScan(`Port scanning is unavailable on ${process.platform}.`)
  }
}
